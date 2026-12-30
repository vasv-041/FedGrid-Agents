"""Build two hourly FedGrid benchmarks from the upstream CityLearn data."""
import csv
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "data" / "research"
SOURCE = ROOT / "citylearn"
SCHEMA = json.loads((SOURCE / "schema.json").read_text(encoding="utf-8"))
HOURS = 24 * 30
START = datetime(2021, 7, 31, 23, tzinfo=timezone.utc)


def read_rows(name):
    with (SOURCE / name).open(newline="", encoding="utf-8-sig") as source:
        return list(csv.DictReader(source))


def building_profile(number, factor):
    rows = read_rows(f"Building_{number}.csv")
    assert len(rows) == 8760
    return [float(row["non_shiftable_load"]) * factor for row in rows[:HOURS]]


def charging_profile(building, charger_name):
    charger = SCHEMA["buildings"][building]["chargers"][charger_name]
    rows = read_rows(charger["charger_simulation"])
    assert len(rows) >= HOURS
    power = charger["attributes"]["max_charging_power"]
    efficiency = charger["attributes"]["efficiency"]
    result = [0.0] * HOURS
    remaining = 0.0
    for index, row in enumerate(rows[:HOURS]):
        if row["electric_vehicle_charger_state"] != "1":
            remaining = 0.0
            continue
        vehicle = row["electric_vehicle_id"]
        previous = rows[index - 1] if index else {}
        arrival_soc = previous.get("electric_vehicle_estimated_soc_arrival")
        departure_soc = row["electric_vehicle_required_soc_departure"]
        if (previous.get("electric_vehicle_charger_state") == "2" and
            previous.get("electric_vehicle_id") == vehicle and arrival_soc and departure_soc):
            capacity = SCHEMA["electric_vehicles_def"][vehicle]["battery"]["attributes"]["capacity"]
            remaining = max(0.0, (float(departure_soc) - float(arrival_soc)) * capacity / (100 * efficiency))
        result[index] = min(power, remaining)
        remaining -= result[index]
    return result


def write_scenario(name, buildings, hubs):
    sites = [(name, category, 0, building_profile(number, scale))
             for name, category, number, scale in buildings]
    for site, chargers in hubs:
        columns = [charging_profile(*charger) for charger in chargers]
        profile = [sum(values) for values in zip(*columns)]
        assert any(profile)
        sites.append((site, "charging_station", len(chargers), profile))
    target = ROOT / f"citylearn-{name}.csv"
    with target.open("w", newline="", encoding="utf-8") as output:
        writer = csv.writer(output)
        writer.writerow(["node_id", "timestamp", "kwh", "node_type", "charger_count", "benchmark_source"])
        for site, category, bays, profile in sites:
            for hour, load in enumerate(profile):
                time = START + timedelta(hours=hour)
                writer.writerow([site, time.isoformat(), round(load, 6), category, bays, "citylearn_2022_plus_evs"])
    print(f"{target.name}: {len(sites)} sites, {len(sites) * HOURS} hourly observations")


write_scenario("residential",
               [("residential_01", "apartment", 1, 3), ("residential_02", "apartment", 2, 3),
                ("residential_03", "apartment", 3, 3), ("modeled_office", "office", 4, 2)],
               [("background_ev_hub", [("Building_1", "charger_1_1"), ("Building_4", "charger_4_1")])])
write_scenario("commercial",
               [("residential_04", "apartment", 5, 3), ("modeled_office_a", "office", 6, 7),
                ("modeled_office_b", "office", 7, 7), ("modeled_mall", "mall", 8, 14)],
               [("background_ev_hub_a", [("Building_5", "charger_5_1"), ("Building_7", "charger_7_1")]),
                ("background_ev_hub_b", [("Building_10", "charger_10_1"), ("Building_12", "charger_12_1"),
                                         ("Building_15", "charger_15_1"), ("Building_15", "charger_15_2")])])

