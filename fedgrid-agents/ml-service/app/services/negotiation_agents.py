"""Multi-agent negotiation service with Gemini structured JSON mode and deterministic fallback.

Each site in the environment operates an autonomous energy agent whose bids reflect its
local policy (cost_first, green_first, or battery_preserving), charger count, and battery
headroom. A coordinator agent resolves slot congestion under the grid capacity limit.
"""

import json
import logging
import uuid
from datetime import datetime, timezone
from typing import Optional

from app.config import settings
from app.db import get_connection, get_meta
from app.models.schemas import (
    AgentBid,
    CoordinatorDecision,
    NegotiationResult,
    NegotiationSignal,
    NodeSummary,
    NodeType,
    PolicyType,
    Position2D,
    ScheduleEntry,
)
from app.services.ledger_client import record_negotiation_blocks

logger = logging.getLogger(__name__)

TIME_SLOTS = [
    "00:00-04:00",  # Off-peak / overnight wind surplus
    "04:00-08:00",  # Early morning ramp
    "08:00-12:00",  # Morning business & solar rise
    "12:00-16:00",  # Peak solar generation window
    "16:00-20:00",  # Evening rush & peak tariff window
    "20:00-00:00",  # Late evening home charging
]

# Slot tariff & renewable cleanliness scores used by policy agents
SLOT_TARIFF_WEIGHT = {
    "00:00-04:00": 0.25,
    "04:00-08:00": 0.45,
    "08:00-12:00": 0.70,
    "12:00-16:00": 0.65,
    "16:00-20:00": 1.00,
    "20:00-00:00": 0.75,
}

SLOT_GREEN_SCORE = {
    "00:00-04:00": 0.78,
    "04:00-08:00": 0.55,
    "08:00-12:00": 0.85,
    "12:00-16:00": 0.96,
    "16:00-20:00": 0.30,
    "20:00-00:00": 0.48,
}


def _row_to_node(row) -> NodeSummary:
    """Convert SQLite node row to NodeSummary."""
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


def update_node_policy(node_id: str, new_policy: PolicyType) -> Optional[NodeSummary]:
    """Persist an updated energy policy for a specific node."""
    with get_connection() as conn:
        cursor = conn.execute(
            "UPDATE nodes SET policy = ? WHERE id = ?",
            (new_policy.value, node_id),
        )
        if cursor.rowcount == 0:
            return None
        row = conn.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
    return _row_to_node(row)


def _get_all_nodes() -> list[NodeSummary]:
    """Load all current nodes from SQLite."""
    with get_connection() as conn:
        rows = conn.execute("SELECT * FROM nodes ORDER BY id ASC").fetchall()
    return [_row_to_node(r) for r in rows]


def _hour_to_slot(hour: int) -> str:
    """Map an integer hour [0, 23] to one of the 6 negotiation windows."""
    idx = (hour // 4) % len(TIME_SLOTS)
    return TIME_SLOTS[idx]


def _build_deterministic_bid(node: NodeSummary, target_hour: int) -> AgentBid:
    """Construct a structured bid strictly honoring a node's local policy and hardware."""
    active_slot = _hour_to_slot(target_hour)
    usable_battery = max(0.0, (node.battery_level - 0.25) * node.battery_capacity_kwh)

    # Base charging demand scales with node peak load and charger bays
    base_request = round(max(12.0, node.peak_kwh * 0.65 + node.charger_count * 1.8), 2)

    if node.policy == PolicyType.COST_FIRST:
        preferred = ["00:00-04:00", "04:00-08:00", "20:00-00:00"]
        if active_slot in ("00:00-04:00", "04:00-08:00"):
            requested = round(base_request * 1.10, 2)
        else:
            # Curtail request during expensive windows to avoid demand charges
            requested = round(base_request * 0.88, 2)
        discharge_offer = round(min(usable_battery * 0.40, node.peak_kwh * 0.35), 2)
        fl_opt_in = True
        priority = 0.72
        reason = (
            f"Cost-first policy targets low-tariff overnight slots ({preferred[0]}, {preferred[1]}), "
            f"offers {discharge_offer} kWh battery arbitrage during peak hours, and joins FL for tariff forecasting."
        )

    elif node.policy == PolicyType.GREEN_FIRST:
        preferred = ["12:00-16:00", "08:00-12:00", "00:00-04:00"]
        requested = round(base_request * 1.00, 2)
        # Discharges aggressively during low-renewable evening window
        discharge_offer = round(min(usable_battery * 0.50, node.peak_kwh * 0.45), 2)
        fl_opt_in = True
        priority = 0.80
        reason = (
            f"Green-first policy aligns EV charging with peak solar/wind generation ({preferred[0]}, {preferred[1]}), "
            f"dispatches {discharge_offer} kWh clean storage to displace fossil peak demand, and participates in FL."
        )

    else:  # BATTERY_PRESERVING
        preferred = ["04:00-08:00", "12:00-16:00", "20:00-00:00"]
        # Gentle charging cap to avoid high C-rate stress
        requested = round(base_request * 0.78, 2)
        # Protects battery health by minimizing discharge cycles
        discharge_offer = round(min(usable_battery * 0.05, 4.0), 2)
        # Conservative compute/battery participation unless SoC is high
        fl_opt_in = node.battery_level >= 0.78
        priority = 0.88
        reason = (
            f"Battery-preserving policy caps charging at {requested} kWh across balanced windows, "
            f"limits discharge to {discharge_offer} kWh to protect cell longevity (SoC {int(node.battery_level * 100)}%), "
            f"and {'joins' if fl_opt_in else 'defers'} FL round to conserve local energy."
        )

    return AgentBid(
        node_id=node.id,
        node_type=node.node_type,
        policy=node.policy,
        preferred_slots=preferred,
        requested_kwh=requested,
        battery_discharge_offer_kwh=discharge_offer,
        fl_participation=fl_opt_in,
        priority_score=priority,
        reason=reason,
    )


def _enforce_capacity_and_resolve(
    bids: list[AgentBid],
    grid_capacity_kwh: float,
    target_hour: int,
) -> tuple[list[ScheduleEntry], CoordinatorDecision, str]:
    """Deterministic capacity-constrained coordinator guaranteeing zero grid overloads."""
    slot_totals: dict[str, float] = {slot: 0.0 for slot in TIME_SLOTS}
    # Use primary preferred slot first, falling back to secondary/off-peak slots when congested
    entries_map: dict[str, ScheduleEntry] = {}
    conflicts_resolved = 0

    # Sort bids by priority descending, then smaller request to maximize fairness
    ordered_bids = sorted(
        bids,
        key=lambda b: (-b.priority_score, b.requested_kwh, b.node_id),
    )

    # Effective net capacity per slot increases when sites discharge batteries
    total_discharge = round(sum(b.battery_discharge_offer_kwh for b in bids), 2)

    for bid in ordered_bids:
        candidate_slots = list(dict.fromkeys(bid.preferred_slots + ["00:00-04:00", "04:00-08:00", "12:00-16:00"]))
        assigned_slots: list[str] = []
        remaining_req = bid.requested_kwh
        allocated_total = 0.0
        shifted_from_primary = False

        # Allocate across up to 2 slots without ever exceeding grid_capacity_kwh in any slot
        for idx, slot in enumerate(candidate_slots):
            if remaining_req <= 0.01:
                break
            headroom = max(0.0, grid_capacity_kwh - slot_totals[slot])

            if headroom <= 1.0:
                if idx == 0:
                    shifted_from_primary = True
                continue

            # Split across preferred slots cleanly if demand is large relative to single-slot headroom
            take = min(remaining_req, headroom)
            take = round(take, 2)
            if take > 0:
                slot_totals[slot] = round(slot_totals[slot] + take, 2)
                assigned_slots.append(slot)
                allocated_total = round(allocated_total + take, 2)
                remaining_req = round(max(0.0, remaining_req - take), 2)
                if idx > 0 and not shifted_from_primary:
                    shifted_from_primary = True

        if not assigned_slots:
            # Pick the least loaded slot and allocate whatever capacity remains
            least_slot = min(TIME_SLOTS, key=lambda s: slot_totals[s])
            headroom = max(0.0, round(grid_capacity_kwh - slot_totals[least_slot], 2))
            take = min(remaining_req, headroom)
            if take > 0:
                slot_totals[least_slot] = round(slot_totals[least_slot] + take, 2)
                assigned_slots.append(least_slot)
                allocated_total = round(allocated_total + take, 2)
                remaining_req = round(max(0.0, remaining_req - take), 2)
            shifted_from_primary = True

        deferred = round(max(0.0, bid.requested_kwh - allocated_total), 2)
        if shifted_from_primary or deferred > 0.5:
            conflicts_resolved += 1

        if deferred > 0.5:
            note = (
                f"Allocated {allocated_total} kWh in {', '.join(assigned_slots)}; "
                f"curtailed/deferred {deferred} kWh to respect {grid_capacity_kwh} kWh grid limit."
            )
        elif shifted_from_primary:
            note = (
                f"Shifted load to {', '.join(assigned_slots)} due to congestion in primary slot; "
                f"full {allocated_total} kWh fulfilled."
            )
        else:
            note = f"Fulfilled {allocated_total} kWh in primary slot {', '.join(assigned_slots)}."

        entries_map[bid.node_id] = ScheduleEntry(
            node_id=bid.node_id,
            policy=bid.policy,
            assigned_slots=assigned_slots,
            allocated_kwh=allocated_total,
            deferred_kwh=deferred,
            battery_discharge_kwh=bid.battery_discharge_offer_kwh,
            fl_participation=bid.fl_participation,
            notes=note,
        )

    # Restore original node ordering for clean UI display
    schedule = [entries_map[b.node_id] for b in bids]
    total_req = round(sum(b.requested_kwh for b in bids), 2)
    total_alloc = round(sum(s.allocated_kwh for s in schedule), 2)
    peak_slot_load = round(max(slot_totals.values()) if slot_totals else 0.0, 2)
    fl_count = sum(1 for s in schedule if s.fl_participation)

    decision = CoordinatorDecision(
        status="CONFLICT_RESOLVED" if conflicts_resolved > 0 else "CLEARED",
        grid_capacity_kwh=round(grid_capacity_kwh, 2),
        total_requested_kwh=total_req,
        total_allocated_kwh=total_alloc,
        total_battery_discharge_kwh=total_discharge,
        peak_slot_load_kwh=peak_slot_load,
        slot_totals_kwh=slot_totals,
        conflicts_resolved=conflicts_resolved,
        fl_participants_count=fl_count,
    )

    policy_counts = {
        p.value: sum(1 for b in bids if b.policy == p)
        for p in PolicyType
    }
    explanation = (
        f"Coordinator evaluated {len(bids)} site bids around target hour {target_hour:02d}:00 "
        f"under a {grid_capacity_kwh:.1f} kWh/slot grid cap (policies: "
        f"{policy_counts['cost_first']} cost-first, {policy_counts['green_first']} green-first, "
        f"{policy_counts['battery_preserving']} battery-preserving). "
        f"Sites offered {total_discharge:.1f} kWh of battery discharge support, allowing "
        f"{total_alloc:.1f} kWh of {total_req:.1f} kWh requested EV load to clear with "
        f"{conflicts_resolved} congestion conflict(s) resolved and peak slot load capped at {peak_slot_load:.1f} kWh. "
        f"{fl_count}/{len(bids)} agents opted into the next federated learning round."
    )

    return schedule, decision, explanation


def _try_gemini_negotiation(
    nodes: list[NodeSummary],
    base_bids: list[AgentBid],
    grid_capacity_kwh: float,
    target_hour: int,
) -> Optional[tuple[list[AgentBid], list[ScheduleEntry], CoordinatorDecision, str]]:
    """Use Gemini structured JSON output to coordinate multi-agent bids when API key is configured."""
    api_key = settings.gemini_api_key.strip()
    if not api_key:
        return None

    try:
        import google.generativeai as genai
    except ImportError:
        logger.warning("google-generativeai package unavailable; falling back to rule-based coordinator.")
        return None

    try:
        genai.configure(api_key=api_key)
        model = genai.GenerativeModel(
            model_name=settings.gemini_model,
            generation_config={
                "response_mime_type": "application/json",
                "temperature": 0.2,
            },
        )

        context_payload = {
            "grid_capacity_kwh_per_slot": grid_capacity_kwh,
            "target_hour": target_hour,
            "available_slots": TIME_SLOTS,
            "nodes": [
                {
                    "node_id": n.id,
                    "node_type": n.node_type.value,
                    "policy": n.policy.value,
                    "charger_count": n.charger_count,
                    "battery_capacity_kwh": n.battery_capacity_kwh,
                    "battery_level": n.battery_level,
                    "avg_kwh": n.avg_kwh,
                    "peak_kwh": n.peak_kwh,
                    "initial_bid": b.model_dump(),
                }
                for n, b in zip(nodes, base_bids)
            ],
        }

        prompt = (
            "You are the FedGrid Agents multi-agent EV energy coordinator.\n"
            "Refine each site's bid and produce a conflict-free charging schedule respecting each node's policy:\n"
            "- cost_first: prefer cheap off-peak slots (00:00-04:00, 04:00-08:00), offer battery arbitrage, join FL.\n"
            "- green_first: prefer solar/wind slots (12:00-16:00, 08:00-12:00), offer generous battery discharge, join FL.\n"
            "- battery_preserving: cap charging kWh, minimize discharge (<5%), conserve battery.\n"
            "CRITICAL CONSTRAINT: Total allocated kWh in ANY single time slot MUST NOT exceed grid_capacity_kwh_per_slot.\n\n"
            "Return ONLY valid JSON with exact keys:\n"
            "{\n"
            '  "bids": [{"node_id": str, "preferred_slots": [str], "requested_kwh": float, '
            '"battery_discharge_offer_kwh": float, "fl_participation": bool, "reason": str}],\n'
            '  "schedule": [{"node_id": str, "assigned_slots": [str], "allocated_kwh": float, '
            '"deferred_kwh": float, "battery_discharge_kwh": float, "fl_participation": bool, "notes": str}],\n'
            '  "explanation": str\n'
            "}\n\n"
            f"Input state:\n{json.dumps(context_payload)}"
        )

        response = model.generate_content(prompt)
        raw_text = (response.text or "").strip()
        if not raw_text:
            return None

        parsed = json.loads(raw_text)
        bid_by_id = {b["node_id"]: b for b in parsed.get("bids", []) if "node_id" in b}
        sched_by_id = {s["node_id"]: s for s in parsed.get("schedule", []) if "node_id" in s}

        refined_bids: list[AgentBid] = []
        for base in base_bids:
            gb = bid_by_id.get(base.node_id)
            if gb:
                slots = [s for s in gb.get("preferred_slots", []) if s in TIME_SLOTS] or base.preferred_slots
                refined_bids.append(
                    AgentBid(
                        node_id=base.node_id,
                        node_type=base.node_type,
                        policy=base.policy,
                        preferred_slots=slots[:3],
                        requested_kwh=round(max(1.0, float(gb.get("requested_kwh", base.requested_kwh))), 2),
                        battery_discharge_offer_kwh=round(
                            max(0.0, float(gb.get("battery_discharge_offer_kwh", base.battery_discharge_offer_kwh))), 2
                        ),
                        fl_participation=bool(gb.get("fl_participation", base.fl_participation)),
                        priority_score=base.priority_score,
                        reason=str(gb.get("reason", base.reason)),
                    )
                )
            else:
                refined_bids.append(base)

        # Validate & enforce hard grid capacity invariant on Gemini's proposed schedule
        # by verifying slot totals; if any slot exceeds capacity or entries are incomplete,
        # pass refined_bids through the deterministic capacity resolver while keeping Gemini's explanation.
        gemini_explanation = str(parsed.get("explanation", "")).strip()
        slot_loads: dict[str, float] = {s: 0.0 for s in TIME_SLOTS}
        valid_gemini_schedule: list[ScheduleEntry] = []
        all_valid = len(sched_by_id) == len(refined_bids)

        if all_valid:
            for bid in refined_bids:
                gs = sched_by_id.get(bid.node_id)
                if not gs:
                    all_valid = False
                    break
                slots = [s for s in gs.get("assigned_slots", []) if s in TIME_SLOTS]
                alloc = round(max(0.0, float(gs.get("allocated_kwh", 0.0))), 2)
                if not slots and alloc > 0:
                    all_valid = False
                    break
                per_slot = alloc / max(1, len(slots))
                for sl in slots:
                    slot_loads[sl] = round(slot_loads[sl] + per_slot, 2)
                valid_gemini_schedule.append(
                    ScheduleEntry(
                        node_id=bid.node_id,
                        policy=bid.policy,
                        assigned_slots=slots or [bid.preferred_slots[0]],
                        allocated_kwh=alloc,
                        deferred_kwh=round(max(0.0, float(gs.get("deferred_kwh", max(0.0, bid.requested_kwh - alloc)))), 2),
                        battery_discharge_kwh=round(
                            max(0.0, float(gs.get("battery_discharge_kwh", bid.battery_discharge_offer_kwh))), 2
                        ),
                        fl_participation=bool(gs.get("fl_participation", bid.fl_participation)),
                        notes=str(gs.get("notes", "Scheduled by Gemini coordinator.")),
                    )
                )

        if all_valid and max(slot_loads.values(), default=0.0) <= grid_capacity_kwh + 0.01:
            total_req = round(sum(b.requested_kwh for b in refined_bids), 2)
            total_alloc = round(sum(s.allocated_kwh for s in valid_gemini_schedule), 2)
            total_dis = round(sum(s.battery_discharge_kwh for s in valid_gemini_schedule), 2)
            conflicts = sum(1 for s in valid_gemini_schedule if s.deferred_kwh > 0.5)
            fl_cnt = sum(1 for s in valid_gemini_schedule if s.fl_participation)
            decision = CoordinatorDecision(
                status="CONFLICT_RESOLVED" if conflicts > 0 else "CLEARED",
                grid_capacity_kwh=round(grid_capacity_kwh, 2),
                total_requested_kwh=total_req,
                total_allocated_kwh=total_alloc,
                total_battery_discharge_kwh=total_dis,
                peak_slot_load_kwh=round(max(slot_loads.values(), default=0.0), 2),
                slot_totals_kwh=slot_loads,
                conflicts_resolved=conflicts,
                fl_participants_count=fl_cnt,
            )
            return (
                refined_bids,
                valid_gemini_schedule,
                decision,
                gemini_explanation or "Gemini coordinator resolved multi-agent bids within grid capacity.",
            )

        # Fallback capacity enforcement on Gemini's refined bids
        schedule, decision, fallback_expl = _enforce_capacity_and_resolve(
            refined_bids, grid_capacity_kwh, target_hour
        )
        return refined_bids, schedule, decision, (gemini_explanation or fallback_expl)

    except Exception as exc:
        logger.warning("Gemini negotiation call failed (%s); using deterministic fallback.", exc)
        return None


def _build_signals(bids: list[AgentBid]) -> list[NegotiationSignal]:
    """Create animation signal hops between site buildings and the central coordinator."""
    signals: list[NegotiationSignal] = []
    for bid in bids:
        signals.append(
            NegotiationSignal(
                from_node=bid.node_id,
                to_node="COORDINATOR",
                signal_type="BID_SUBMIT",
                policy=bid.policy,
            )
        )
    for bid in bids:
        signals.append(
            NegotiationSignal(
                from_node="COORDINATOR",
                to_node=bid.node_id,
                signal_type="SCHEDULE_COMMIT",
                policy=bid.policy,
            )
        )
    return signals


def run_negotiation_round(
    target_hour: int = 18,
    grid_capacity_override: Optional[float] = None,
    prefer_gemini: bool = True,
) -> NegotiationResult:
    """Execute a full multi-agent bidding and conflict-resolution round."""
    nodes = _get_all_nodes()
    if not nodes:
        raise ValueError("No environment nodes available. Upload a dataset first.")

    grid_capacity = float(
        grid_capacity_override
        if grid_capacity_override is not None
        else get_meta("grid_capacity_kwh", 250.0)
    )

    base_bids = [_build_deterministic_bid(node, target_hour) for node in nodes]

    mode = "fallback"
    final_bids = base_bids
    schedule: list[ScheduleEntry]
    decision: CoordinatorDecision
    explanation: str

    gemini_result = (
        _try_gemini_negotiation(nodes, base_bids, grid_capacity, target_hour)
        if prefer_gemini
        else None
    )

    if gemini_result is not None:
        final_bids, schedule, decision, explanation = gemini_result
        mode = "gemini"
    else:
        schedule, decision, explanation = _enforce_capacity_and_resolve(
            base_bids, grid_capacity, target_hour
        )

    signals = _build_signals(final_bids)
    neg_id = f"neg_{uuid.uuid4().hex[:10]}"
    ts_now = datetime.now(timezone.utc).isoformat()

    ledger_block_index = record_negotiation_blocks(
        negotiation_id=neg_id,
        mode=mode,
        decision=decision,
        schedule=schedule,
    )

    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO negotiations (
                id, timestamp, bids_json, coordinator_decision_json,
                schedule_json, explanation, mode, ledger_block_index
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                neg_id,
                ts_now,
                json.dumps([b.model_dump() for b in final_bids]),
                json.dumps(decision.model_dump()),
                json.dumps([s.model_dump() for s in schedule]),
                explanation,
                mode,
                ledger_block_index,
            ),
        )

    return NegotiationResult(
        id=neg_id,
        timestamp=ts_now,
        target_hour=target_hour,
        bids=final_bids,
        coordinator_decision=decision,
        schedule=schedule,
        signals=signals,
        explanation=explanation,
        mode=mode,
        ledger_block_index=ledger_block_index,
    )


def get_negotiation_history() -> list[NegotiationResult]:
    """Fetch stored negotiation rounds ordered from newest to oldest."""
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT * FROM negotiations ORDER BY timestamp DESC"
        ).fetchall()

    results: list[NegotiationResult] = []
    for r in rows:
        bids = [AgentBid(**b) for b in json.loads(r["bids_json"])]
        decision = CoordinatorDecision(**json.loads(r["coordinator_decision_json"]))
        schedule = [ScheduleEntry(**s) for s in json.loads(r["schedule_json"])]
        signals = _build_signals(bids)
        results.append(
            NegotiationResult(
                id=str(r["id"]),
                timestamp=str(r["timestamp"]),
                target_hour=18,
                bids=bids,
                coordinator_decision=decision,
                schedule=schedule,
                signals=signals,
                explanation=str(r["explanation"]),
                mode=str(r["mode"]),
                ledger_block_index=r["ledger_block_index"],
            )
        )
    return results
