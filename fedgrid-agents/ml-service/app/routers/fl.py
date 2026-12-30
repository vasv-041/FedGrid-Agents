"""Federated Learning endpoints: single round, multi-round, metrics, and global model."""

from fastapi import APIRouter, HTTPException

from app.models.schemas import (
    FLMetricsResponse,
    FLModelResponse,
    FLRoundRequest,
    FLRoundResult,
    FLRunRequest,
)
from app.services.fl_engine import (
    get_current_model,
    get_fl_metrics,
    reset_fl_rounds,
    run_federated_round,
    run_federated_rounds,
)

router = APIRouter(prefix="/fl", tags=["Federated Learning"])


@router.post("/round", response_model=FLRoundResult)
def trigger_fl_round(body: FLRoundRequest | None = None) -> FLRoundResult:
    """Execute one FedAvg round across participating nodes."""
    req = body or FLRoundRequest()
    try:
        return run_federated_round(
            participants=req.participants,
            local_epochs=req.local_epochs,
            learning_rate=req.learning_rate,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc


@router.post("/run", response_model=FLMetricsResponse)
def trigger_fl_run(body: FLRunRequest | None = None) -> FLMetricsResponse:
    """Execute N sequential FedAvg rounds and return updated metrics + baselines."""
    req = body or FLRunRequest()
    try:
        run_federated_rounds(
            rounds=req.rounds,
            participants=req.participants,
            local_epochs=req.local_epochs,
            learning_rate=req.learning_rate,
        )
        return get_fl_metrics()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"message": str(exc)}) from exc


@router.get("/metrics", response_model=FLMetricsResponse)
def read_fl_metrics() -> FLMetricsResponse:
    """Return full FL round history along with local-only and centralized baselines."""
    return get_fl_metrics()


@router.get("/model", response_model=FLModelResponse)
def read_fl_model() -> FLModelResponse:
    """Return the latest global FedAvg model weights and SHA-256 update hash."""
    model = get_current_model()
    if model is None:
        raise HTTPException(
            status_code=404,
            detail={"message": "No federated model trained yet. Run at least one FL round first."},
        )
    return model


@router.post("/reset")
def clear_fl_history() -> dict[str, str]:
    """Clear FL round history so training can be re-run cleanly for demos."""
    reset_fl_rounds()
    return {"message": "Federated learning round history cleared."}
