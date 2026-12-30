"""HTTP client integrating ml-service with the Java Proof-of-Authority ledger-service."""

import logging
from typing import Any, Optional

import httpx

from app.config import settings
from app.models.schemas import CoordinatorDecision, ScheduleEntry

logger = logging.getLogger(__name__)


def post_block(
    block_type: str,
    payload: dict[str, Any],
    validator_id: str,
) -> Optional[int]:
    """Post a block to ledger-service and return its assigned block index, or None if unreachable."""
    url = f"{settings.ledger_service_url.rstrip('/')}/blocks"
    body = {
        "type": block_type,
        "payload": payload,
        "validator_id": validator_id,
    }
    try:
        with httpx.Client(timeout=2.5) as client:
            resp = client.post(url, json=body)
            if resp.status_code in (200, 201):
                data = resp.json()
                return int(data["index"])
            logger.warning(
                "Ledger service rejected %s block (%s): %s",
                block_type,
                resp.status_code,
                resp.text,
            )
    except Exception as exc:
        logger.warning("Ledger service unavailable (%s); continuing without block index.", exc)
    return None


def record_fl_model_block(
    round_number: int,
    model_hash: str,
    global_mae: float,
    global_rmse: float,
    participants: list[str],
    update_bytes: int,
) -> Optional[int]:
    """Record a privacy-preserving MODEL_UPDATE block (model hash only, never raw data)."""
    payload = {
        "round_number": round_number,
        "model_hash": model_hash,
        "global_mae": global_mae,
        "global_rmse": global_rmse,
        "participants": participants,
        "participant_count": len(participants),
        "update_bytes": update_bytes,
    }
    return post_block("MODEL_UPDATE", payload, "validator_fl_aggregator")


def record_negotiation_blocks(
    negotiation_id: str,
    mode: str,
    decision: CoordinatorDecision,
    schedule: list[ScheduleEntry],
) -> Optional[int]:
    """Record NEGOTIATION_DECISION and ENERGY_TRANSACTION settlement blocks on the ledger."""
    decision_payload = {
        "negotiation_id": negotiation_id,
        "mode": mode,
        "status": decision.status,
        "grid_capacity_kwh": decision.grid_capacity_kwh,
        "total_requested_kwh": decision.total_requested_kwh,
        "total_allocated_kwh": decision.total_allocated_kwh,
        "peak_slot_load_kwh": decision.peak_slot_load_kwh,
        "conflicts_resolved": decision.conflicts_resolved,
        "fl_participants_count": decision.fl_participants_count,
    }
    decision_block_idx = post_block(
        "NEGOTIATION_DECISION",
        decision_payload,
        "validator_grid_coordinator",
    )

    if decision.total_allocated_kwh > 0:
        tx_payload = {
            "negotiation_id": negotiation_id,
            "total_allocated_kwh": decision.total_allocated_kwh,
            "total_battery_discharge_kwh": decision.total_battery_discharge_kwh,
            "settlement_nodes": [
                {
                    "node_id": entry.node_id,
                    "policy": entry.policy.value,
                    "allocated_kwh": entry.allocated_kwh,
                    "battery_discharge_kwh": entry.battery_discharge_kwh,
                    "slots": entry.assigned_slots,
                }
                for entry in schedule
            ],
        }
        post_block(
            "ENERGY_TRANSACTION",
            tx_payload,
            "validator_grid_coordinator",
        )

    return decision_block_idx
