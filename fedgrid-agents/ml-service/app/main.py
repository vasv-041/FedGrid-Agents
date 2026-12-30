"""FastAPI application entrypoint for FedGrid Agents ml-service."""

from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import settings
from app.db import init_db
from app.routers import dataset, environment, fl, negotiation


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Initialize SQLite schema on service startup."""
    init_db()
    yield


app = FastAPI(
    title=settings.app_name,
    version="1.0.0",
    description="Dataset ingestion, isolated site environments, FedAvg forecasting, and multi-agent negotiation.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)

app.include_router(dataset.router)
app.include_router(environment.router)
app.include_router(fl.router)
app.include_router(negotiation.router)


@app.get("/health")
def health_check() -> dict[str, str]:
    """Liveness probe for Docker and local verification."""
    return {"status": "ok", "service": "ml-service"}
