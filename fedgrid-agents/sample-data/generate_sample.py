"""
Sample Energy Dataset Generator for FedGrid Agents.

Generates a realistic multi-site hourly electricity demand CSV (sample_energy.csv)
covering four site categories: apartment, office, mall, and charging_station.
Uses only Python standard library modules so it can run in any Python 3.11+ environment.
"""

import csv
import math
import random
from datetime import datetime, timedelta
from pathlib import Path


# Site profiles: (node_id, node_type, days_of_history, base_kwh, amplitude_kwh)
# Note: Some sites intentionally have shorter local history (e.g., 4-5 days)
# to realistically demonstrate how Federated Learning improves forecasts for
# data-scarce sites compared to local-only training.
SITE_PROFILES = [
    ("apt_north_01", "apartment", 14, 28.0, 22.0),
    ("apt_south_02", "apartment", 2, 34.0, 26.0),
    ("office_hq_01", "office", 14, 52.0, 68.0),
    ("office_tech_02", "office", 2, 45.0, 58.0),
    ("mall_central_01", "mall", 14, 110.0, 130.0),
    ("ev_hub_downtown", "charging_station", 14, 65.0, 95.0),
    ("ev_hub_highway", "charging_station", 2, 70.0, 105.0),
]


def _diurnal_multiplier(node_type: str, hour: int, is_weekend: bool) -> float:
    """Return a realistic normalized load factor [0.0, 1.3] for a site type and hour."""
    if node_type == "apartment":
        # Morning bump (7-9), strong evening + home EV charging peak (18-23)
        morning = 0.45 * math.exp(-((hour - 8.0) ** 2) / 3.5)
        evening = 1.00 * math.exp(-((hour - 20.5) ** 2) / 7.5)
        late_ev = 0.35 * math.exp(-((hour - 23.0) ** 2) / 3.0)
        weekend_boost = 1.12 if is_weekend else 1.0
        return (0.15 + morning + evening + late_ev) * weekend_boost

    if node_type == "office":
        # Workday ramp 8am-6pm, steep drop nights and weekends
        workday_curve = math.exp(-((hour - 13.0) ** 2) / 14.0)
        commuter_ev = 0.25 * math.exp(-((hour - 10.0) ** 2) / 3.0)
        factor = 0.32 if is_weekend else 1.0
        return (0.10 + workday_curve + commuter_ev) * factor

    if node_type == "mall":
        # Shopping hours 10am-9pm, noticeably busier on weekends
        retail_curve = math.exp(-((hour - 16.0) ** 2) / 18.0)
        weekend_boost = 1.25 if is_weekend else 0.95
        return (0.15 + retail_curve) * weekend_boost

    # charging_station: twin rush-hour peaks + steady midday fast-charging
    morning_rush = 0.70 * math.exp(-((hour - 9.0) ** 2) / 4.0)
    midday_topup = 0.55 * math.exp(-((hour - 13.5) ** 2) / 5.0)
    evening_rush = 1.05 * math.exp(-((hour - 18.5) ** 2) / 6.0)
    weekend_shift = 1.05 if is_weekend else 1.0
    return (0.12 + morning_rush + midday_topup + evening_rush) * weekend_shift


def generate_rows(
    end_time: datetime | None = None,
    seed: int = 42,
) -> list[dict[str, str | float]]:
    """Generate sorted synthetic hourly consumption rows for all configured sites."""
    rng = random.Random(seed)
    if end_time is None:
        end_time = datetime(2026, 3, 15, 23, 0, 0)

    rows: list[dict[str, str | float]] = []

    for node_id, node_type, days, base_kwh, amp_kwh in SITE_PROFILES:
        total_hours = days * 24
        start_time = end_time - timedelta(hours=total_hours - 1)
        prev_noise = 0.0

        for step in range(total_hours):
            ts = start_time + timedelta(hours=step)
            hour = ts.hour
            is_weekend = ts.weekday() >= 5

            load_factor = _diurnal_multiplier(node_type, hour, is_weekend)
            # Autoregressive noise gives realistic temporal correlation for lag features
            noise_scale = 0.06 * amp_kwh if days >= 10 else 0.10 * amp_kwh
            prev_noise = 0.55 * prev_noise + rng.gauss(0.0, noise_scale)

            kwh = max(2.0, base_kwh + amp_kwh * load_factor + prev_noise)
            rows.append(
                {
                    "node_id": node_id,
                    "timestamp": ts.strftime("%Y-%m-%dT%H:%M:%S"),
                    "kwh": round(kwh, 2),
                    "node_type": node_type,
                }
            )

    rows.sort(key=lambda r: (str(r["timestamp"]), str(r["node_id"])))
    return rows


def write_sample_csv(output_path: Path | None = None) -> Path:
    """Write sample_energy.csv to disk and return the resolved file path."""
    if output_path is None:
        output_path = Path(__file__).resolve().parent / "sample_energy.csv"

    output_path.parent.mkdir(parents=True, exist_ok=True)
    rows = generate_rows()

    with output_path.open("w", newline="", encoding="utf-8") as csv_file:
        writer = csv.DictWriter(
            csv_file, fieldnames=["node_id", "timestamp", "kwh", "node_type"]
        )
        writer.writeheader()
        writer.writerows(rows)

    return output_path


if __name__ == "__main__":
    dest = write_sample_csv()
    print(f"Generated sample dataset at {dest}")
