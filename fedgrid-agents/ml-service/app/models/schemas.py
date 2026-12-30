"""Pydantic schemas for dataset ingestion, environment state, and federated learning."""

from enum import Enum
from typing import Optional
from pydantic import BaseModel, Field


class NodeType(str, Enum):
    """Supported site categories in the smart city grid."""

    APARTMENT = "apartment"
    OFFICE = "office"
    MALL = "mall"
    CHARGING_STATION = "charging_station"


class PolicyType(str, Enum):
    """Agent energy coordination policies."""

    COST_FIRST = "cost_first"
    GREEN_FIRST = "green_first"
    BATTERY_PRESERVING = "battery_preserving"


class ColumnMapping(BaseModel):
    """Optional header mapping when uploaded CSV columns differ from standard names."""

    node_id: str = "node_id"
    timestamp: str = "timestamp"
    kwh: str = "kwh"
    node_type: str = "node_type"


class Position2D(BaseModel):
    """2D city grid coordinates used by the 3D simulation scene."""

    x: float
    z: float


class NodeSummary(BaseModel):
    """Public summary of a simulated site node (excludes raw consumption rows)."""

    id: str
    node_type: NodeType
    charger_count: int
    battery_capacity_kwh: float
    battery_level: float = Field(..., ge=0.0, le=1.0)
    policy: PolicyType
    sample_count: int
    avg_kwh: float
    peak_kwh: float
    min_kwh: float
    position: Position2D
    data_partition_ref: str


class TimeSeriesPoint(BaseModel):
    """Single hourly demand reading for visualization."""

    timestamp: str
    kwh: float


class PlaybackFrame(BaseModel):
    """Synchronized hourly snapshot across all nodes for 3D city playback."""

    timestamp: str
    loads: dict[str, float]


class EnvironmentResponse(BaseModel):
    """Complete environment state returned to the frontend."""

    initialized: bool
    nodes: list[NodeSummary]
    total_rows: int
    grid_capacity_kwh: float
    time_range: dict[str, str]
    playback_frames: list[PlaybackFrame]


class NodeDetailResponse(BaseModel):
    """Single node details including its local demand curve for inspection."""

    node: NodeSummary
    timeseries: list[TimeSeriesPoint]


class UploadResponse(BaseModel):
    """Result of CSV ingestion and environment construction."""

    message: str
    node_count: int
    total_rows: int
    grid_capacity_kwh: float
    warnings: list[str] = Field(default_factory=list)
    environment: EnvironmentResponse


class InspectResponse(BaseModel):
    """CSV inspection response for optional column-mapping UI."""

    headers: list[str]
    sample_rows: list[dict[str, str]]
    needs_mapping: bool
    suggested_mapping: dict[str, str]


class FLRoundRequest(BaseModel):
    """Configuration for executing a single federated learning round."""

    participants: Optional[list[str]] = None
    local_epochs: int = Field(default=6, ge=1, le=50)
    learning_rate: float = Field(default=0.08, gt=0.0001, le=1.0)


class FLRunRequest(BaseModel):
    """Configuration for executing N sequential federated learning rounds."""

    rounds: int = Field(default=5, ge=1, le=30)
    participants: Optional[list[str]] = None
    local_epochs: int = Field(default=6, ge=1, le=50)
    learning_rate: float = Field(default=0.08, gt=0.0001, le=1.0)


class NodeErrorMetric(BaseModel):
    """Evaluation error metrics computed locally on a node's test split."""

    mae: float
    rmse: float
    train_samples: int
    test_samples: int


class FLRoundResult(BaseModel):
    """Telemetry recorded for a single FedAvg round."""

    round_number: int
    global_mae: float
    global_rmse: float
    local_avg_mae: float
    centralized_mae: float
    centralized_rmse: float
    per_node_error: dict[str, NodeErrorMetric]
    participants: list[str]
    update_bytes: int
    model_hash: str
    timestamp: str
    ledger_block_index: Optional[int] = None


class BaselineMetrics(BaseModel):
    """Comparison baselines for federated vs local-only vs centralized training."""

    local_only_mae: float
    local_only_rmse: float
    per_node_local_error: dict[str, NodeErrorMetric]
    centralized_mae: float
    centralized_rmse: float


class FLMetricsResponse(BaseModel):
    """Full FL training history and baseline comparisons."""

    rounds: list[FLRoundResult]
    baselines: Optional[BaselineMetrics] = None
    latest_round: Optional[FLRoundResult] = None


class FLModelResponse(BaseModel):
    """Current global demand forecasting model parameters (no raw data)."""

    round_number: int
    feature_names: list[str]
    weights: list[float]
    bias: float
    target_scale_kwh: float
    model_hash: str
    timestamp: str


class PolicyUpdateRequest(BaseModel):
    """Request payload for updating a node agent's local energy policy."""

    policy: PolicyType


class NegotiateRequest(BaseModel):
    """Optional parameters for triggering a multi-agent negotiation round."""

    target_hour: int = Field(default=18, ge=0, le=23)
    grid_capacity_override: Optional[float] = Field(default=None, gt=0.0)
    prefer_gemini: bool = True


class AgentBid(BaseModel):
    """Structured bid submitted by an individual site agent."""

    node_id: str
    node_type: NodeType
    policy: PolicyType
    preferred_slots: list[str]
    requested_kwh: float
    battery_discharge_offer_kwh: float
    fl_participation: bool
    priority_score: float
    reason: str


class ScheduleEntry(BaseModel):
    """Conflict-resolved charging and discharge allocation for a single site."""

    node_id: str
    policy: PolicyType
    assigned_slots: list[str]
    allocated_kwh: float
    deferred_kwh: float
    battery_discharge_kwh: float
    fl_participation: bool
    notes: str


class CoordinatorDecision(BaseModel):
    """Aggregate grid coordinator resolution summary."""

    status: str
    grid_capacity_kwh: float
    total_requested_kwh: float
    total_allocated_kwh: float
    total_battery_discharge_kwh: float
    peak_slot_load_kwh: float
    slot_totals_kwh: dict[str, float]
    conflicts_resolved: int
    fl_participants_count: int


class NegotiationSignal(BaseModel):
    """Visual message event between nodes and coordinator for 3D scene playback."""

    from_node: str
    to_node: str
    signal_type: str
    policy: PolicyType


class NegotiationResult(BaseModel):
    """Complete record of one multi-agent negotiation round."""

    id: str
    timestamp: str
    target_hour: int
    bids: list[AgentBid]
    coordinator_decision: CoordinatorDecision
    schedule: list[ScheduleEntry]
    signals: list[NegotiationSignal]
    explanation: str
    mode: str
    ledger_block_index: Optional[int] = None

