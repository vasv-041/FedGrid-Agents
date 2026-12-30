"""Dataset upload, inspection, and sample CSV download endpoints."""

import csv
import io
import json
import math
import random
from datetime import datetime, timedelta
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import Response

from app.config import settings
from app.models.schemas import ColumnMapping, InspectResponse, UploadResponse
from app.services.environment_builder import build_environment
from app.services.ingestion import IngestionError, inspect_csv, parse_and_validate_csv

router = APIRouter(prefix="/dataset", tags=["Dataset"])


def _fallback_sample_csv() -> str:
    """Generate sample CSV content in-memory if sample_energy.csv is not mounted."""
    profiles = [
        ("apt_north_01", "apartment", 14, 28.0, 22.0),
        ("apt_south_02", "apartment", 2, 34.0, 26.0),
        ("office_hq_01", "office", 14, 52.0, 68.0),
        ("office_tech_02", "office", 2, 45.0, 58.0),
        ("mall_central_01", "mall", 14, 110.0, 130.0),
        ("ev_hub_downtown", "charging_station", 14, 65.0, 95.0),
        ("ev_hub_highway", "charging_station", 2, 70.0, 105.0),
    ]
    rng = random.Random(42)
    end_time = datetime(2026, 3, 15, 23, 0, 0)
    rows = []

    for node_id, node_type, days, base_kwh, amp_kwh in profiles:
        total_hours = days * 24
        start_time = end_time - timedelta(hours=total_hours - 1)
        prev_noise = 0.0
        for step in range(total_hours):
            ts = start_time + timedelta(hours=step)
            h = ts.hour
            wknd = ts.weekday() >= 5
            if node_type == "apartment":
                lf = (0.15 + 0.45 * math.exp(-((h - 8) ** 2) / 3.5) + math.exp(-((h - 20.5) ** 2) / 7.5)) * (1.12 if wknd else 1.0)
            elif node_type == "office":
                lf = (0.10 + math.exp(-((h - 13) ** 2) / 14.0)) * (0.32 if wknd else 1.0)
            elif node_type == "mall":
                lf = (0.15 + math.exp(-((h - 16) ** 2) / 18.0)) * (1.25 if wknd else 0.95)
            else:
                lf = (0.12 + 0.7 * math.exp(-((h - 9) ** 2) / 4.0) + 1.05 * math.exp(-((h - 18.5) ** 2) / 6.0)) * (1.05 if wknd else 1.0)
            prev_noise = 0.55 * prev_noise + rng.gauss(0.0, 0.07 * amp_kwh)
            rows.append(
                {
                    "node_id": node_id,
                    "timestamp": ts.strftime("%Y-%m-%dT%H:%M:%S"),
                    "kwh": round(max(2.0, base_kwh + amp_kwh * lf + prev_noise), 2),
                    "node_type": node_type,
                }
            )

    rows.sort(key=lambda r: (r["timestamp"], r["node_id"]))
    buf = io.StringIO()
    writer = csv.DictWriter(buf, fieldnames=["node_id", "timestamp", "kwh", "node_type"])
    writer.writeheader()
    writer.writerows(rows)
    return buf.getvalue()


@router.post("/inspect", response_model=InspectResponse)
async def inspect_dataset(file: UploadFile = File(...)) -> InspectResponse:
    """Inspect uploaded CSV headers and first few rows for optional column mapping."""
    raw_bytes = await file.read()
    try:
        result = inspect_csv(raw_bytes)
        return InspectResponse(**result)
    except IngestionError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={
                "message": exc.message,
                "details": exc.details,
                "detected_headers": exc.detected_headers,
                "missing_columns": exc.missing_columns,
            },
        ) from exc


@router.post("/upload", response_model=UploadResponse)
async def upload_dataset(
    file: UploadFile = File(...),
    column_mapping: Optional[str] = Form(default=None),
) -> UploadResponse:
    """Validate uploaded CSV, apply optional column mapping, and build node partitions."""
    raw_bytes = await file.read()

    parsed_mapping: Optional[ColumnMapping] = None
    if column_mapping and column_mapping.strip():
        try:
            mapping_dict = json.loads(column_mapping)
            parsed_mapping = ColumnMapping(**mapping_dict)
        except Exception as exc:
            raise HTTPException(
                status_code=400,
                detail={
                    "message": f"Invalid column_mapping JSON: {exc}",
                    "details": [],
                },
            ) from exc

    try:
        df, warnings = parse_and_validate_csv(raw_bytes, mapping=parsed_mapping)
    except IngestionError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={
                "message": exc.message,
                "details": exc.details,
                "detected_headers": exc.detected_headers,
                "missing_columns": exc.missing_columns,
            },
        ) from exc

    filename = file.filename or "uploaded.csv"
    env = build_environment(df, filename=filename)

    return UploadResponse(
        message=f"Successfully built environment with {len(env.nodes)} isolated site nodes from {env.total_rows} records.",
        node_count=len(env.nodes),
        total_rows=env.total_rows,
        grid_capacity_kwh=env.grid_capacity_kwh,
        warnings=warnings,
        environment=env,
    )


@router.get("/sample")
def download_sample_csv() -> Response:
    """Return the sample_energy.csv dataset for quick testing and demos."""
    sample_path = Path(settings.sample_csv_path)
    if sample_path.exists():
        content = sample_path.read_text(encoding="utf-8")
    else:
        content = _fallback_sample_csv()

    return Response(
        content=content,
        media_type="text/csv",
        headers={
            "Content-Disposition": 'attachment; filename="sample_energy.csv"'
        },
    )
