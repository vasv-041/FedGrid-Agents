"""Environment state and per-node inspection endpoints."""

from fastapi import APIRouter, HTTPException

from app.models.schemas import EnvironmentResponse, NodeDetailResponse
from app.services.environment_builder import get_environment, get_node_detail

router = APIRouter(tags=["Environment"])


@router.get("/environment", response_model=EnvironmentResponse)
def read_environment() -> EnvironmentResponse:
    """Return all nodes, partition summaries, policies, and 3D playback frames."""
    return get_environment()


@router.get("/environment/nodes/{node_id}", response_model=NodeDetailResponse)
def read_node_detail(node_id: str) -> NodeDetailResponse:
    """Return a single node's summary and local time series for the detail panel."""
    detail = get_node_detail(node_id)
    if detail is None:
        raise HTTPException(
            status_code=404,
            detail={"message": f"Node '{node_id}' not found in current environment."},
        )
    return detail
