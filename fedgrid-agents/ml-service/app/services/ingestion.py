"""CSV dataset inspection, validation, and normalization service."""

import io
from typing import Optional
import pandas as pd

from app.models.schemas import ColumnMapping, NodeType


REQUIRED_COLUMNS = ("node_id", "timestamp", "kwh", "node_type")
VALID_NODE_TYPES = {member.value for member in NodeType}
MAX_ROWS = 100_000

# Common header aliases used to suggest automatic column mappings
HEADER_ALIASES = {
    "node_id": ["node_id", "node", "site_id", "site", "building_id", "building", "id", "station_id"],
    "timestamp": ["timestamp", "time", "datetime", "date_time", "ts", "date"],
    "kwh": ["kwh", "load", "demand", "energy", "consumption", "power_kwh", "usage", "value"],
    "node_type": ["node_type", "type", "site_type", "category", "building_type", "kind"],
}


class IngestionError(Exception):
    """Structured validation error with friendly details for the frontend."""

    def __init__(
        self,
        message: str,
        status_code: int = 400,
        details: Optional[list[str]] = None,
        detected_headers: Optional[list[str]] = None,
        missing_columns: Optional[list[str]] = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.details = details or []
        self.detected_headers = detected_headers or []
        self.missing_columns = missing_columns or []


def _decode_csv_bytes(raw_bytes: bytes) -> str:
    """Decode uploaded CSV bytes safely, stripping UTF-8 BOM if present."""
    if not raw_bytes or not raw_bytes.strip():
        raise IngestionError("Uploaded file is empty. Please select a non-empty CSV file.")

    try:
        return raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError:
        try:
            return raw_bytes.decode("latin-1")
        except UnicodeDecodeError as exc:
            raise IngestionError(
                "Could not decode CSV file as UTF-8 text. Please export as standard UTF-8 CSV."
            ) from exc


def suggest_column_mapping(headers: list[str]) -> tuple[bool, dict[str, str]]:
    """Inspect CSV headers and suggest mappings for required columns."""
    normalized = {h.strip().lower(): h for h in headers}
    suggested: dict[str, str] = {}
    exact_match_all = True

    for target_col in REQUIRED_COLUMNS:
        if target_col in headers:
            suggested[target_col] = target_col
            continue

        exact_match_all = False
        matched = ""
        for alias in HEADER_ALIASES[target_col]:
            if alias in normalized:
                matched = normalized[alias]
                break
        suggested[target_col] = matched

    return (not exact_match_all), suggested


def inspect_csv(raw_bytes: bytes) -> dict:
    """Read CSV headers and first 5 rows so the UI can offer optional column mapping."""
    text = _decode_csv_bytes(raw_bytes)
    try:
        df = pd.read_csv(io.StringIO(text), nrows=5, dtype=str, keep_default_na=False)
    except Exception as exc:
        raise IngestionError(f"Invalid CSV format: {exc}") from exc

    headers = [str(col).strip() for col in df.columns.tolist()]
    if not headers:
        raise IngestionError("CSV header row is missing.")

    needs_mapping, suggested = suggest_column_mapping(headers)
    sample_rows = df.fillna("").to_dict(orient="records")
    return {
        "headers": headers,
        "sample_rows": sample_rows,
        "needs_mapping": needs_mapping,
        "suggested_mapping": suggested,
    }


def parse_and_validate_csv(
    raw_bytes: bytes,
    mapping: Optional[ColumnMapping] = None,
) -> tuple[pd.DataFrame, list[str]]:
    """Validate uploaded CSV against schema and return normalized DataFrame + warnings."""
    text = _decode_csv_bytes(raw_bytes)

    try:
        df = pd.read_csv(io.StringIO(text), dtype=str, keep_default_na=False)
    except Exception as exc:
        raise IngestionError(f"Could not parse CSV file: {exc}") from exc

    # Normalize column whitespace
    df.columns = [str(col).strip() for col in df.columns]
    detected_headers = list(df.columns)

    if len(df) == 0:
        raise IngestionError(
            "CSV contains headers but zero data rows.",
            detected_headers=detected_headers,
        )

    if len(df) > MAX_ROWS:
        raise IngestionError(
            f"CSV has {len(df):,} rows, which exceeds the {MAX_ROWS:,}-row safety limit.",
            detected_headers=detected_headers,
        )

    # Apply optional column mapping
    col_map = mapping or ColumnMapping()
    source_to_target = {
        col_map.node_id.strip(): "node_id",
        col_map.timestamp.strip(): "timestamp",
        col_map.kwh.strip(): "kwh",
        col_map.node_type.strip(): "node_type",
    }

    missing = [
        target
        for source, target in source_to_target.items()
        if source not in detected_headers
    ]
    if missing:
        raise IngestionError(
            f"Missing required column(s): {', '.join(missing)}. Map your CSV headers or use standard column names (node_id, timestamp, kwh, node_type).",
            detected_headers=detected_headers,
            missing_columns=missing,
        )

    # Check for duplicate target mappings (two fields mapped to same source column)
    if len(set(source_to_target.keys())) < len(REQUIRED_COLUMNS):
        raise IngestionError(
            "Each required field (node_id, timestamp, kwh, node_type) must map to a distinct CSV column.",
            detected_headers=detected_headers,
        )

    df = df[list(source_to_target.keys())].rename(columns=source_to_target).copy()

    errors: list[str] = []
    warnings: list[str] = []

    # Validate node_id
    df["node_id"] = df["node_id"].astype(str).str.strip()
    empty_nodes = df.index[df["node_id"] == ""].tolist()
    if empty_nodes:
        for idx in empty_nodes[:5]:
            errors.append(f"Row {idx + 2}: missing node_id value.")

    # Validate node_type
    df["node_type"] = df["node_type"].astype(str).str.strip().str.lower()
    # Allow minor friendly normalization such as spaces/hyphens in 'charging station'
    df["node_type"] = df["node_type"].str.replace(" ", "_", regex=False).str.replace("-", "_", regex=False)
    invalid_type_mask = ~df["node_type"].isin(VALID_NODE_TYPES)
    if invalid_type_mask.any():
        bad_rows = df.index[invalid_type_mask].tolist()
        for idx in bad_rows[:5]:
            bad_val = df.at[idx, "node_type"]
            errors.append(
                f"Row {idx + 2}: unknown node_type '{bad_val}'. Expected one of: apartment, office, mall, charging_station."
            )

    # Validate kwh (finite, numeric, non-negative)
    kwh_numeric = pd.to_numeric(df["kwh"], errors="coerce")
    bad_kwh_mask = kwh_numeric.isna()
    if bad_kwh_mask.any():
        for idx in df.index[bad_kwh_mask].tolist()[:5]:
            errors.append(f"Row {idx + 2}: invalid kwh value '{df.at[idx, 'kwh']}' (must be a number).")

    neg_kwh_mask = (~bad_kwh_mask) & (kwh_numeric < 0)
    if neg_kwh_mask.any():
        for idx in df.index[neg_kwh_mask].tolist()[:5]:
            errors.append(f"Row {idx + 2}: negative kwh value ({kwh_numeric.at[idx]}); must be non-negative.")

    # Validate timestamp (ISO 8601 / standard parseable timestamps)
    parsed_ts = pd.to_datetime(df["timestamp"], errors="coerce", format="mixed")
    bad_ts_mask = parsed_ts.isna()
    if bad_ts_mask.any():
        for idx in df.index[bad_ts_mask].tolist()[:5]:
            errors.append(
                f"Row {idx + 2}: invalid timestamp '{df.at[idx, 'timestamp']}'. Expected ISO 8601 format (e.g. 2026-03-02T14:00:00)."
            )

    if errors:
        total_error_rows = int(
            (
                (df["node_id"] == "")
                | invalid_type_mask
                | bad_kwh_mask
                | neg_kwh_mask
                | bad_ts_mask
            ).sum()
        )
        raise IngestionError(
            f"Dataset validation failed across {total_error_rows} row(s).",
            details=errors[:10],
            detected_headers=detected_headers,
        )

    df["kwh"] = kwh_numeric.astype(float).round(4)
    df["timestamp_dt"] = parsed_ts
    df["timestamp"] = parsed_ts.dt.strftime("%Y-%m-%dT%H:%M:%S")

    # Sort and deduplicate identical (node_id, timestamp) if needed
    before_dedup = len(df)
    df = df.sort_values(["node_id", "timestamp_dt"]).drop_duplicates(
        subset=["node_id", "timestamp"], keep="last"
    )
    dropped = before_dedup - len(df)
    if dropped > 0:
        warnings.append(f"Deduplicated {dropped} duplicate (node_id, timestamp) row(s).")

    # Check minimum readings per node for meaningful simulation/FL
    counts = df.groupby("node_id").size()
    small_nodes = counts[counts < 8].index.tolist()
    if small_nodes:
        warnings.append(
            f"Node(s) {', '.join(small_nodes)} have fewer than 8 readings and may be skipped during federated training."
        )

    return df.drop(columns=["timestamp_dt"]).reset_index(drop=True), warnings
