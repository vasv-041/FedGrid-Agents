"""Normalize independent research experiments for the root FedGrid runtime."""
import argparse
import csv
import io
import json
import math
import re
import struct
import zipfile
import zlib
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

UTC = timezone.utc
HOUR = timedelta(hours=1)


def measurement(value):
    try:
        value = float(value)
    except (ValueError, TypeError):
        return None
    return value if math.isfinite(value) and value >= 0 else None


def iso(time):
    return time.astimezone(UTC).isoformat().replace("+00:00", "Z")


def write_csv(path, columns, rows):
    with path.open("w", newline="", encoding="utf-8") as file:
        writer = csv.writer(file)
        writer.writerow(columns)
        writer.writerows(rows)


def opsd(source, output):
    demand, solar = [], []
    previous = {}
    with source.open(encoding="utf-8-sig", newline="") as file:
        reader = csv.DictReader(file)
        columns = [key for key in reader.fieldnames if key.endswith(("_grid_import", "_pv"))]
        if "utc_timestamp" not in reader.fieldnames or not columns:
            raise ValueError("Expected the OPSD hourly single-index CSV")
        for row in reader:
            time = datetime.fromisoformat(row["utc_timestamp"])
            if time >= datetime(2016, 7, 1, 1, tzinfo=UTC):
                break
            for key in columns:
                value = measurement(row[key])
                earlier = previous.get(key)
                previous[key] = (time, value)
                if not earlier:
                    continue
                start, before = earlier
                if start.month != 6 or start.year != 2016 or time - start != HOUR:
                    continue
                if value is None or before is None or value < before:
                    continue
                delta = round(value - before, 6)
                if key.endswith("_grid_import"):
                    site = key.removesuffix("_grid_import")
                    # Residential source labels map to the application's residential rendering category.
                    kind = "apartment" if "_residential" in site else "generic"
                    demand.append((site, iso(start), delta, kind))
                else:
                    solar.append((key, iso(start), delta))
    if not demand:
        raise ValueError("No valid June 2016 OPSD demand intervals")
    write_csv(output / "opsd-grid-import.csv", ("node_id", "timestamp", "kwh", "node_type"), demand)
    write_csv(output / "opsd-pv.csv", ("meter_id", "timestamp", "generation_kwh"), solar)
    return {"demand_rows": len(demand), "solar_rows": len(solar), "sites": len({r[0] for r in demand})}


def uci_prefix(source):
    """Read the first ZIP member when the official download is a byte prefix."""
    with source.open("rb") as file:
        header = file.read(30)
        if len(header) != 30 or header[:4] != b"PK\x03\x04":
            raise ValueError("Expected the official UCI ZIP archive")
        flag, method = struct.unpack_from("<HH", header, 6)
        name_size, extra_size = struct.unpack_from("<HH", header, 26)
        name = file.read(name_size).decode("utf-8")
        file.read(extra_size)
        if flag & 1 or method != 8 or not name.endswith("LD2011_2014.txt"):
            raise ValueError("Unsupported UCI ZIP prefix")
        expanded = zlib.decompressobj(-15).decompress(file.read())
    return expanded.decode("utf-8-sig").rsplit("\n", 1)[0]


def uci_rows(file):
    reader = csv.reader(file, delimiter=";")
    clients = next(reader)[1:]
    start = datetime(2011, 1, 1)
    stop = start + timedelta(days=30)
    buckets = defaultdict(list)
    for row in reader:
        if len(row) != len(clients) + 1:
            continue
        # The source timestamps label the interval end. In January Lisbon uses UTC.
        time = datetime.fromisoformat(row[0]) - timedelta(minutes=15)
        if time >= stop:
            break
        if time >= start:
            buckets[time].append(row[1:])
    expected = [start + timedelta(minutes=15 * i) for i in range(30 * 96)]
    if any(len(buckets[time]) != 1 for time in expected):
        raise ValueError("The UCI file does not contain the complete 30-day quarter-hour window")
    selected = []
    for index, client in enumerate(clients):
        values = [measurement(buckets[time][0][index].replace(",", ".")) for time in expected]
        if any(value is None for value in values) or not any(values):
            continue
        selected.append((client, values))
        if len(selected) == 10:
            break
    if len(selected) != 10:
        raise ValueError("Fewer than 10 active, complete UCI client series")
    return [
        (client, iso(expected[i].replace(tzinfo=UTC)), round(sum(values[i:i+4]) * 0.25, 6), "generic")
        for client, values in selected for i in range(0, len(values), 4)
    ]


def uci(source, output):
    if zipfile.is_zipfile(source):
        with zipfile.ZipFile(source) as archive:
            member = next(name for name in archive.namelist() if Path(name).name == "LD2011_2014.txt" and not name.startswith("__MACOSX"))
            with archive.open(member) as file:
                rows = uci_rows(io.TextIOWrapper(file, encoding="utf-8-sig"))
    else:
        rows = uci_rows(io.StringIO(uci_prefix(source)))
    write_csv(output / "uci-load.csv", ("node_id", "timestamp", "kwh", "node_type"), rows)
    return {"demand_rows": len(rows), "sites": len({r[0] for r in rows})}


def acn_time(value):
    if not value:
        raise ValueError("Missing session timestamp")
    try:
        time = datetime.fromisoformat(value)
    except ValueError:
        time = parsedate_to_datetime(value)
    if time.tzinfo is None:
        raise ValueError("Session timestamps require a timezone")
    return time


def acn(source, output):
    payload = json.loads(source.read_text(encoding="utf-8"))
    if isinstance(payload, dict):
        if "_items" not in payload:
            raise ValueError("Expected ACN session records in _items")
        payload = payload["_items"]
    sessions = {}
    for record in payload:
        if not isinstance(record, dict):
            continue
        key = record.get("sessionID") or record.get("_id")
        energy = measurement(record.get("kWhDelivered"))
        station, space = record.get("stationID"), record.get("spaceID")
        if not key or not station or not space or energy is None:
            continue
        try:
            start = acn_time(record.get("connectionTime"))
            end = acn_time(record.get("disconnectTime"))
            done = acn_time(record["doneChargingTime"]) if record.get("doneChargingTime") else None
        except (ValueError, TypeError, OverflowError):
            continue
        if end <= start or (done is not None and not start <= done <= end):
            continue
        row = (key, record.get("siteID", ""), station, space, iso(start), iso(end), iso(done) if done else "", energy)
        if key in sessions and sessions[key] != row:
            raise ValueError(f"Conflicting ACN records for session {key}")
        sessions[key] = row
    if not sessions:
        raise ValueError("No valid ACN session records")
    write_csv(output / "acn-sessions.csv",
              ("session_id", "site_id", "station_id", "space_id", "connected_at", "disconnected_at", "charging_done_at", "session_kwh"),
              sorted(sessions.values(), key=lambda row: row[4]))
    ordered = sorted(sessions.values(), key=lambda row: row[4])
    last_departures = {}
    overlaps = 0
    for _, site, _, space, start, end, _, _ in ordered:
        bay = (site, space)
        if start < last_departures.get(bay, ""):
            overlaps += 1
        last_departures[bay] = max(end, last_departures.get(bay, ""))
    return {
        "sessions": len(sessions),
        "distinct_recorded_spaces": len(last_departures),
        "overlapping_records": overlaps,
        "delivered_kwh": round(sum(row[-1] for row in ordered), 2),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", choices=("opsd", "uci", "acn"))
    parser.add_argument("source", type=Path)
    parser.add_argument("--output", type=Path, default=Path("data/research"))
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    print(json.dumps({"dataset": args.dataset, **{"opsd": opsd, "uci": uci, "acn": acn}[args.dataset](args.source, args.output)}))

