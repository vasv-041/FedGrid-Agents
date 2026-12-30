"""Multi-agent negotiation and node policy management endpoints."""

from fastapi import APIRouter, HTTPException

from app.models.schemas import (
    NegotiateRequest,
    NegotiationResult,
    NodeSummary,
    PolicyUpdateRequest,
)
from app.services.negotiation_agents import (
    get_negotiation_history,
    run_negotiation_round,
    update_node_policy,
)

router = APIRouter(tags=["Negotiation & Policies"])


@router.post("/negotiate", response_model=NegotiationResult)
def trigger_negotiation(body: NegotiateRequest | None = None) -> NegotiationResult:
    """Run one multi-agent bidding and capacity-constrained coordination round."""
    req = body or NegotiateRequest()
    try:
        return run_negotiation_round(
            target_hour=req.target_hour,
            grid_capacity_override=req.grid_capacity_override,
            prefer_gemini=req.prefer_gemini,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc


@router.get("/negotiations", response_model=list[NegotiationResult])
def list_negotiations() -> list[NegotiationResult]:
    """Return full negotiation round history (newest first)."""
    return get_negotiation_history()


@router.put("/nodes/{node_id}/policy", response_model=NodeSummary)
def change_node_policy(node_id: str, body: PolicyUpdateRequest) -> NodeSummary:
    """Update a site agent's local energy policy (cost_first | green_first | battery_preserving)."""
    updated = update_node_policy(node_id, body.policy)
    if updated is None:
        raise HTTPException(
            status_code=404,
            detail={"message": f"Node '{node_id}' not found in current environment."},
        )
    return updated
