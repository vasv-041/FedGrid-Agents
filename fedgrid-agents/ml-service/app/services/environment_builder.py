"""Environment builder: converts validated CSV data into isolated node partitions."""

import hashlib
import math
from datetime import datetime, timezone
import pandas as pd

from app.db import clear_environment_data, get_connection, get_meta, set_meta
from app.models.schemas import (
    EnvironmentResponse,
    NodeDetailResponse,
    NodeSummary,
    NodeType,
    PlaybackFrame,
    PolicyType,
    Position2D,
    TimeSeriesPoint,
)

# Hardware defaults per site category: (charger_range, battery_kwh_range, default_policy)
NODE_SPECS = {
    NodeType.APARTMENT.value: ((4, 10), (80.0, 140.0), PolicyType.COST_FIRST.value),
    NodeType.OFFICE.value: ((8, 18), (140.0, 260.0), PolicyType.GREEN_FIRST.value),
    NodeType.MALL.value: ((16, 30), (260.0, 440.0), PolicyType.COST_FIRST.value),
    NodeType.CHARGING_STATION.value: ((12, 26), (320.0, 580.0), PolicyType.BATTERY_PRESERVING.value),
}

POLICY_CYCLE = [
    PolicyType.COST_FIRST.value,
    PolicyType.GREEN_FIRST.value,
    PolicyType.BATTERY_PRESERVING.value,
]

MAX_PLAYBACK_FRAMES = 336  # Up to 14 days of hourly frames for smooth 30+ FPS 3D city playback


def _deterministic_unit(seed_str: str) -> float:
    """Return a deterministic float in [0.0, 1.0) derived from node_id."""
    digest = hashlib.sha256(seed_str.encode("utf-8")).digest()
    val = int.from_bytes(digest[:4], "big")
    return val / float(2**32)


def _compute_city_positions(node_ids: list[str]) -> dict[str, tuple[float, float]]:
    """Arrange buildings cleanly on city blocks around the central aggregator plaza."""
    count = len(node_ids)
    positions: dict[str, tuple[float, float]] = {}

    if count == 0:
        return positions

    # Place nodes on a tidy rectangular ring / block grid with spacing for roads
    cols = max(2, math.ceil(math.sqrt(count + 1)))
    spacing = 11.0
    slots: list[tuple[float, float]] = []

    row = 0
    while len(slots) < count:
        for col in range(cols):
            x = (col - (cols - 1) / 2.0) * spacing
            z = (row - (cols - 1) / 2.0) * spacing
            # Reserve center (near 0, 0) for the FL aggregator tower
            if abs(x) < 3.5 and abs(z) < 3.5:
                continue
            slots.append((round(x, 2), round(z, 2)))
            if len(slots) >= count:
                break
        row += 1

    for idx, node_id in enumerate(sorted(node_ids)):
        positions[node_id] = slots[idx]
    return positions


def build_environment(df: pd.DataFrame, filename: str = "uploaded.csv") -> EnvironmentResponse:
    """Partition uploaded CSV per node_id, store in SQLite, and build city metadata."""
    clear_environment_data()

    now_iso = datetime.now(timezone.utc).isoformat()
    unique_nodes = sorted(df["node_id"].unique().tolist())
    positions = _compute_city_positions(unique_nodes)

    node_rows = []
    partition_rows = []
    total_peak_kwh = 0.0
    avg_kwh_list = []

    for idx, node_id in enumerate(unique_nodes):
        sub = df[df["node_id"] == node_id].sort_values("timestamp")
        # Dominant node_type if mixed rows exist for same node_id
        node_type = str(sub["node_type"].mode().iloc[0])
        u = _deterministic_unit(node_id)

        (c_min, c_max), (b_min, b_max), base_policy = NODE_SPECS[node_type]
        charger_count = int(round(c_min + u * (c_max - c_min)))
        battery_capacity = round(b_min + u * (b_max - b_min), 1)
        battery_level = round(0.55 + ((u * 1.7) % 0.30), 2)

        # Mix initial policies slightly across nodes of the same type for rich demos
        if idx % 3 == 1 and node_type in (NodeType.APARTMENT.value, NodeType.MALL.value):
            policy = POLICY_CYCLE[(idx + 1) % len(POLICY_CYCLE)]
        else:
            policy = base_policy

        avg_kwh = float(sub["kwh"].mean())
        peak_kwh = float(sub["kwh"].max())
        min_kwh = float(sub["kwh"].min())
        sample_count = int(len(sub))
        pos_x, pos_z = positions[node_id]

        total_peak_kwh += peak_kwh
        avg_kwh_list.append(avg_kwh)

        node_rows.append(
            (
                node_id,
                node_type,
                charger_count,
                battery_capacity,
                battery_level,
                policy,
                sample_count,
                round(avg_kwh, 2),
                round(peak_kwh, 2),
                round(min_kwh, 2),
                pos_x,
                pos_z,
                now_iso,
            )
        )

        # Store isolated partition rows
        for ts_val, kwh_val in zip(sub["timestamp"], sub["kwh"]):
            partition_rows.append((node_id, str(ts_val), float(kwh_val)))

    # Set aggregate grid capacity around 78% of combined site peaks so negotiation has real contention
    grid_capacity_kwh = round(max(50.0, total_peak_kwh * 0.78), 2)
    target_scale_kwh = round(max(10.0, sum(avg_kwh_list) / max(1, len(avg_kwh_list))), 2)

    with get_connection() as conn:
        conn.executemany(
            """
            INSERT INTO nodes (
                id, node_type, charger_count, battery_capacity_kwh, battery_level,
                policy, sample_count, avg_kwh, peak_kwh, min_kwh, pos_x, pos_z, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            node_rows,
        )
        conn.executemany(
            """
            INSERT INTO node_partitions (node_id, timestamp, kwh)
            VALUES (?, ?, ?)
            """,
            partition_rows,
        )

    set_meta("grid_capacity_kwh", grid_capacity_kwh)
    set_meta("target_scale_kwh", target_scale_kwh)
    set_meta("total_rows", int(len(df)))
    set_meta("time_start", str(df["timestamp"].min()))
    set_meta("time_end", str(df["timestamp"].max()))
    set_meta("dataset_filename", filename)

    return get_environment()


def _row_to_node_summary(row) -> NodeSummary:
    """Map SQLite row to NodeSummary schema."""
    return NodeSummary(
        id=row["id"],
        node_type=NodeType(row["node_type"]),
        charger_count=int(row["charger_count"]),
        battery_capacity_kwh=float(row["battery_capacity_kwh"]),
        battery_level=float(row["battery_level"]),
        policy=PolicyType(row["policy"]),
        sample_count=int(row["sample_count"]),
        avg_kwh=float(row["avg_kwh"]),
        peak_kwh=float(row["peak_kwh"]),
        min_kwh=float(row["min_kwh"]),
        position=Position2D(x=float(row["pos_x"]), z=float(row["pos_z"])),
        data_partition_ref=f"partition://local/{row['id']}",
    )


def get_environment() -> EnvironmentResponse:
    """Return full environment summary and synchronized playback frames for the 3D scene."""
    with get_connection() as conn:
        node_rows = conn.execute("SELECT * FROM nodes ORDER BY id ASC").fetchall()

    if not node_rows:
        return EnvironmentResponse(
            initialized=False,
            nodes=[],
            total_rows=0,
            grid_capacity_kwh=0.0,
            time_range={"start": "", "end": ""},
            playback_frames=[],
        )

    nodes = [_row_to_node_summary(r) for r in node_rows]

    # Build synchronized playback timeline from partitions (for 3D city animation)
    with get_connection() as conn:
        ts_rows = conn.execute(
            "SELECT DISTINCT timestamp FROM node_partitions ORDER BY timestamp ASC"
        ).fetchall()
        all_timestamps = [r["timestamp"] for r in ts_rows]

        # Uniformly sample timestamps if dataset is very long
        if len(all_timestamps) > MAX_PLAYBACK_FRAMES:
            step = len(all_timestamps) / MAX_PLAYBACK_FRAMES
            selected_timestamps = [
                all_timestamps[int(i * step)] for i in range(MAX_PLAYBACK_FRAMES)
            ]
        else:
            selected_timestamps = all_timestamps

        selected_set = set(selected_timestamps)
        partition_data = conn.execute(
            "SELECT node_id, timestamp, kwh FROM node_partitions ORDER BY timestamp ASC"
        ).fetchall()

    frames_map: dict[str, dict[str, float]] = {ts: {} for ts in selected_timestamps}
    for row in partition_data:
        ts = row["timestamp"]
        if ts in selected_set:
            frames_map[ts][row["node_id"]] = round(float(row["kwh"]), 2)

    playback_frames = [
        PlaybackFrame(timestamp=ts, loads=frames_map[ts])
        for ts in selected_timestamps
    ]

    return EnvironmentResponse(
        initialized=True,
        nodes=nodes,
        total_rows=int(get_meta("total_rows", 0)),
        grid_capacity_kwh=float(get_meta("grid_capacity_kwh", 0.0)),
        time_range={
            "start": str(get_meta("time_start", "")),
            "end": str(get_meta("time_end", "")),
        },
        playback_frames=playback_frames,
    )


def get_node_detail(node_id: str) -> NodeDetailResponse | None:
    """Fetch a single node's summary and its own local consumption time series."""
    with get_connection() as conn:
        node_row = conn.execute(
            "SELECT * FROM nodes WHERE id = ?",
            (node_id,),
        ).fetchone()
        if node_row is None:
            return None

        ts_rows = conn.execute(
            """
            SELECT timestamp, kwh
            FROM node_partitions
            WHERE node_id = ?
            ORDER BY timestamp ASC
            """,
            (node_id,),
        ).fetchall()

    timeseries = [
        TimeSeriesPoint(timestamp=r["timestamp"], kwh=round(float(r["kwh"]), 2))
        for r in ts_rows
    ]
    return NodeDetailResponse(
        node=_row_to_node_summary(node_row),
        timeseries=timeseries,
    )
