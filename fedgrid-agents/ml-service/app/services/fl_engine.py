"""Custom Federated Learning engine implementing FedAvg without external FL frameworks.

Privacy guarantee:
  Each node partition reads ONLY its own local consumption rows (WHERE node_id = ?),
  standardizes load strictly using its own local mean/std, builds local lag +
  diurnal features, runs local gradient updates, and returns ONLY weight vectors
  and aggregate evaluation metrics. Raw consumption records never leave a node.
"""

import hashlib
import json
import math
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Optional

import numpy as np
from sklearn.linear_model import Ridge

from app.db import get_connection
from app.models.schemas import (
    BaselineMetrics,
    FLMetricsResponse,
    FLModelResponse,
    FLRoundResult,
    NodeErrorMetric,
    NodeType,
)
from app.services.ledger_client import record_fl_model_block

NODE_TYPE_ORDER = [
    NodeType.APARTMENT.value,
    NodeType.OFFICE.value,
    NodeType.MALL.value,
    NodeType.CHARGING_STATION.value,
]

FEATURE_NAMES = [
    "lag_1_z",
    "lag_2_z",
    "lag_3_z",
    "rolling_mean_4_z",
    "delta_1_z",
    "apt_hour_sin",
    "apt_hour_cos",
    "apt_weekend",
    "office_hour_sin",
    "office_hour_cos",
    "office_weekend",
    "mall_hour_sin",
    "mall_hour_cos",
    "mall_weekend",
    "ev_hour_sin",
    "ev_hour_cos",
    "ev_weekend",
]
NUM_FEATURES = len(FEATURE_NAMES)
L2_REG = 0.002


@dataclass
class NodeLocalDataset:
    """Strictly isolated local train/test matrices and private scaler for one node."""

    node_id: str
    node_type: str
    local_mean: float
    local_std: float
    X_train: np.ndarray
    y_train: np.ndarray
    X_test: np.ndarray
    y_test: np.ndarray


def _load_node_local_dataset(node_id: str, node_type: str) -> Optional[NodeLocalDataset]:
    """Read ONLY one node's partition and construct local standardized lag/diurnal features."""
    with get_connection() as conn:
        rows = conn.execute(
            """
            SELECT timestamp, kwh
            FROM node_partitions
            WHERE node_id = ?
            ORDER BY timestamp ASC
            """,
            (node_id,),
        ).fetchall()

    if len(rows) < 10:
        return None

    kwh_vals = np.array([float(r["kwh"]) for r in rows], dtype=np.float64)
    timestamps = [datetime.fromisoformat(str(r["timestamp"])) for r in rows]

    # Compute standardization statistics strictly on this node's training portion
    raw_split = max(6, int(len(kwh_vals) * 0.70))
    local_mean = float(np.mean(kwh_vals[:raw_split]))
    local_std = float(np.std(kwh_vals[:raw_split]))
    if local_std < 1e-3:
        local_std = max(1.0, local_mean * 0.1)

    type_flags = [1.0 if node_type == nt else 0.0 for nt in NODE_TYPE_ORDER]

    features = []
    targets = []
    # Start at t = 4 so lag_1..lag_3 and 4-hour rolling window exist
    for t in range(4, len(kwh_vals)):
        z1 = (kwh_vals[t - 1] - local_mean) / local_std
        z2 = (kwh_vals[t - 2] - local_mean) / local_std
        z3 = (kwh_vals[t - 3] - local_mean) / local_std
        z4 = (float(np.mean(kwh_vals[t - 4 : t])) - local_mean) / local_std
        delta_1 = z1 - z2

        ts = timestamps[t]
        hour_angle = 2.0 * math.pi * (ts.hour / 24.0)
        h_sin = math.sin(hour_angle)
        h_cos = math.cos(hour_angle)
        is_wknd = 1.0 if ts.weekday() >= 5 else 0.0

        row_feats = [z1, z2, z3, z4, delta_1]
        for flag in type_flags:
            row_feats.extend([flag * h_sin, flag * h_cos, flag * is_wknd])

        features.append(row_feats)
        targets.append((kwh_vals[t] - local_mean) / local_std)

    X = np.array(features, dtype=np.float64)
    y = np.array(targets, dtype=np.float64)

    split_idx = max(4, int(len(X) * 0.70))
    if split_idx >= len(X):
        split_idx = len(X) - 2
    if split_idx < 2 or (len(X) - split_idx) < 1:
        return None

    return NodeLocalDataset(
        node_id=node_id,
        node_type=node_type,
        local_mean=local_mean,
        local_std=local_std,
        X_train=X[:split_idx],
        y_train=y[:split_idx],
        X_test=X[split_idx:],
        y_test=y[split_idx:],
    )


def _evaluate_model(
    weights: np.ndarray,
    bias: float,
    X: np.ndarray,
    y: np.ndarray,
    local_std: float,
) -> tuple[float, float]:
    """Evaluate model locally and convert standardized errors back to real kWh."""
    preds = X @ weights + bias
    errors_kwh = (preds - y) * local_std
    mae = float(np.mean(np.abs(errors_kwh)))
    rmse = float(np.sqrt(np.mean(errors_kwh**2)))
    return round(mae, 3), round(rmse, 3)


def _local_train_sgd(
    dataset: NodeLocalDataset,
    init_weights: np.ndarray,
    init_bias: float,
    epochs: int,
    learning_rate: float,
) -> tuple[np.ndarray, float, int]:
    """Run local mini-batch SGD with L2 regularization on one node's private data."""
    w = init_weights.copy()
    b = float(init_bias)
    X = dataset.X_train
    y = dataset.y_train
    n = len(X)

    feature_energy = float(np.mean(np.sum(X**2, axis=1))) + 1.0
    safe_lr = min(learning_rate, 0.45 / feature_energy)

    batch_size = min(32, n)
    for _ in range(epochs):
        for start in range(0, n, batch_size):
            end = min(start + batch_size, n)
            Xb = X[start:end]
            yb = y[start:end]
            m = len(Xb)

            preds = Xb @ w + b
            err = preds - yb
            grad_w = (Xb.T @ err) / m + L2_REG * w
            grad_b = float(np.mean(err))

            grad_norm = float(np.linalg.norm(grad_w))
            if grad_norm > 3.0:
                grad_w = grad_w * (3.0 / grad_norm)

            w -= safe_lr * grad_w
            b -= safe_lr * grad_b

    return w, b, n


def compute_baselines(datasets: dict[str, NodeLocalDataset]) -> BaselineMetrics:
    """Compute local-only and centralized reference baselines across all nodes."""
    per_node_local: dict[str, NodeErrorMetric] = {}
    local_maes = []
    local_rmses = []

    train_X_list = []
    train_y_list = []

    for node_id, ds in datasets.items():
        # Local-only baseline: Ridge fit strictly on this single node's local training rows
        local_model = Ridge(alpha=0.05)
        local_model.fit(ds.X_train, ds.y_train)
        mae, rmse = _evaluate_model(
            local_model.coef_,
            float(local_model.intercept_),
            ds.X_test,
            ds.y_test,
            ds.local_std,
        )
        per_node_local[node_id] = NodeErrorMetric(
            mae=mae,
            rmse=rmse,
            train_samples=len(ds.X_train),
            test_samples=len(ds.X_test),
        )
        local_maes.append(mae)
        local_rmses.append(rmse)

        train_X_list.append(ds.X_train)
        train_y_list.append(ds.y_train)

    local_only_mae = round(float(np.mean(local_maes)), 3)
    local_only_rmse = round(float(np.mean(local_rmses)), 3)

    # Centralized reference benchmark (offline upper bound across pooled standardized features)
    X_pool = np.vstack(train_X_list)
    y_pool = np.concatenate(train_y_list)
    central_model = Ridge(alpha=1.0)
    central_model.fit(X_pool, y_pool)

    cent_maes = []
    cent_rmses = []
    for ds in datasets.values():
        c_mae, c_rmse = _evaluate_model(
            central_model.coef_,
            float(central_model.intercept_),
            ds.X_test,
            ds.y_test,
            ds.local_std,
        )
        cent_maes.append(c_mae)
        cent_rmses.append(c_rmse)

    centralized_mae = round(float(np.mean(cent_maes)), 3)
    centralized_rmse = round(float(np.mean(cent_rmses)), 3)

    return BaselineMetrics(
        local_only_mae=local_only_mae,
        local_only_rmse=local_only_rmse,
        per_node_local_error=per_node_local,
        centralized_mae=centralized_mae,
        centralized_rmse=centralized_rmse,
    )


def _compute_model_hash(round_number: int, weights: list[float], bias: float) -> str:
    """Create a deterministic SHA-256 hash of the aggregated global model update."""
    payload = json.dumps(
        {
            "round": round_number,
            "weights": [round(float(v), 8) for v in weights],
            "bias": round(float(bias), 8),
        },
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _load_all_eligible_datasets() -> dict[str, NodeLocalDataset]:
    """Load isolated local datasets for each node in the environment."""
    with get_connection() as conn:
        node_rows = conn.execute("SELECT id, node_type FROM nodes ORDER BY id ASC").fetchall()

    datasets: dict[str, NodeLocalDataset] = {}
    for row in node_rows:
        ds = _load_node_local_dataset(row["id"], row["node_type"])
        if ds is not None:
            datasets[row["id"]] = ds
    return datasets


def run_federated_round(
    participants: Optional[list[str]] = None,
    local_epochs: int = 8,
    learning_rate: float = 0.08,
) -> FLRoundResult:
    """Execute one FedAvg round across participating nodes and persist metrics."""
    datasets = _load_all_eligible_datasets()
    if not datasets:
        raise ValueError(
            "No eligible nodes with sufficient history found. Upload a dataset first."
        )

    if participants:
        active_ids = [nid for nid in participants if nid in datasets]
        if not active_ids:
            raise ValueError("None of the requested participant node_ids are eligible.")
    else:
        active_ids = list(datasets.keys())

    baselines = compute_baselines(datasets)

    with get_connection() as conn:
        last_row = conn.execute(
            "SELECT * FROM fl_rounds ORDER BY round_number DESC LIMIT 1"
        ).fetchone()

    if last_row is None:
        round_number = 1
        global_weights = np.zeros(NUM_FEATURES, dtype=np.float64)
        global_bias = 0.0
    else:
        round_number = int(last_row["round_number"]) + 1
        global_weights = np.array(json.loads(last_row["weights_json"]), dtype=np.float64)
        global_bias = float(last_row["bias"])

    # Step 1: Local training strictly inside each participating node
    local_updates: list[tuple[np.ndarray, float, int]] = []
    total_train_samples = 0

    for node_id in active_ids:
        w_k, b_k, n_k = _local_train_sgd(
            datasets[node_id],
            global_weights,
            global_bias,
            epochs=local_epochs,
            learning_rate=learning_rate,
        )
        local_updates.append((w_k, b_k, n_k))
        total_train_samples += n_k

    # Step 2: FedAvg weighted by local sample count
    new_weights = np.zeros(NUM_FEATURES, dtype=np.float64)
    new_bias = 0.0
    for w_k, b_k, n_k in local_updates:
        weight_factor = n_k / float(total_train_samples)
        new_weights += weight_factor * w_k
        new_bias += weight_factor * b_k

    # Step 3: Evaluate global model locally on each node's test partition
    per_node_error: dict[str, NodeErrorMetric] = {}
    node_maes = []
    node_rmses = []

    for node_id, ds in datasets.items():
        mae, rmse = _evaluate_model(new_weights, new_bias, ds.X_test, ds.y_test, ds.local_std)
        per_node_error[node_id] = NodeErrorMetric(
            mae=mae,
            rmse=rmse,
            train_samples=len(ds.X_train),
            test_samples=len(ds.X_test),
        )
        node_maes.append(mae)
        node_rmses.append(rmse)

    global_mae = round(float(np.mean(node_maes)), 3)
    global_rmse = round(float(np.mean(node_rmses)), 3)

    sample_payload = json.dumps(
        {
            "weights": [round(float(v), 6) for v in new_weights.tolist()],
            "bias": round(float(new_bias), 6),
            "samples": 100,
        }
    ).encode("utf-8")
    update_bytes = len(active_ids) * len(sample_payload)

    weights_list = [round(float(v), 6) for v in new_weights.tolist()]
    bias_val = round(float(new_bias), 6)
    model_hash = _compute_model_hash(round_number, weights_list, bias_val)
    ts_now = datetime.now(timezone.utc).isoformat()

    per_node_json = json.dumps(
        {k: v.model_dump() for k, v in per_node_error.items()}
    )

    ledger_block_index = record_fl_model_block(
        round_number=round_number,
        model_hash=model_hash,
        global_mae=global_mae,
        global_rmse=global_rmse,
        participants=active_ids,
        update_bytes=update_bytes,
    )

    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO fl_rounds (
                round_number, global_mae, global_rmse, local_avg_mae,
                centralized_mae, centralized_rmse, per_node_error_json,
                participants_json, update_bytes, model_hash,
                weights_json, bias, timestamp, ledger_block_index
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                round_number,
                global_mae,
                global_rmse,
                baselines.local_only_mae,
                baselines.centralized_mae,
                baselines.centralized_rmse,
                per_node_json,
                json.dumps(active_ids),
                update_bytes,
                model_hash,
                json.dumps(weights_list),
                bias_val,
                ts_now,
                ledger_block_index,
            ),
        )

    return FLRoundResult(
        round_number=round_number,
        global_mae=global_mae,
        global_rmse=global_rmse,
        local_avg_mae=baselines.local_only_mae,
        centralized_mae=baselines.centralized_mae,
        centralized_rmse=baselines.centralized_rmse,
        per_node_error=per_node_error,
        participants=active_ids,
        update_bytes=update_bytes,
        model_hash=model_hash,
        timestamp=ts_now,
        ledger_block_index=ledger_block_index,
    )


def run_federated_rounds(
    rounds: int = 5,
    participants: Optional[list[str]] = None,
    local_epochs: int = 8,
    learning_rate: float = 0.08,
) -> list[FLRoundResult]:
    """Execute N sequential FedAvg rounds and return their telemetry."""
    results = []
    for _ in range(rounds):
        results.append(
            run_federated_round(
                participants=participants,
                local_epochs=local_epochs,
                learning_rate=learning_rate,
            )
        )
    return results


def get_fl_metrics() -> FLMetricsResponse:
    """Return full FL round history along with local-only and centralized baselines."""
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT * FROM fl_rounds ORDER BY round_number ASC"
        ).fetchall()

    datasets = _load_all_eligible_datasets()
    baselines = compute_baselines(datasets) if datasets else None

    rounds_list: list[FLRoundResult] = []
    for r in rows:
        raw_per_node = json.loads(r["per_node_error_json"])
        per_node = {
            nid: NodeErrorMetric(**metrics)
            for nid, metrics in raw_per_node.items()
        }
        rounds_list.append(
            FLRoundResult(
                round_number=int(r["round_number"]),
                global_mae=float(r["global_mae"]),
                global_rmse=float(r["global_rmse"]),
                local_avg_mae=float(r["local_avg_mae"]),
                centralized_mae=float(r["centralized_mae"]),
                centralized_rmse=float(r["centralized_rmse"]),
                per_node_error=per_node,
                participants=json.loads(r["participants_json"]),
                update_bytes=int(r["update_bytes"]),
                model_hash=str(r["model_hash"]),
                timestamp=str(r["timestamp"]),
                ledger_block_index=r["ledger_block_index"] if "ledger_block_index" in r.keys() else None,
            )
        )

    return FLMetricsResponse(
        rounds=rounds_list,
        baselines=baselines,
        latest_round=rounds_list[-1] if rounds_list else None,
    )


def get_current_model() -> Optional[FLModelResponse]:
    """Return the latest global FedAvg model weights and hash."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM fl_rounds ORDER BY round_number DESC LIMIT 1"
        ).fetchone()

    if row is None:
        return None

    return FLModelResponse(
        round_number=int(row["round_number"]),
        feature_names=FEATURE_NAMES,
        weights=[float(w) for w in json.loads(row["weights_json"])],
        bias=float(row["bias"]),
        target_scale_kwh=1.0,
        model_hash=str(row["model_hash"]),
        timestamp=str(row["timestamp"]),
    )


def reset_fl_rounds() -> None:
    """Clear recorded FL rounds while preserving the uploaded environment."""
    with get_connection() as conn:
        conn.execute("DELETE FROM fl_rounds")
