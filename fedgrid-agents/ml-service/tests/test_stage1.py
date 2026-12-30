"""Stage 1 verification tests for ingestion, environment building, and FedAvg."""

from pathlib import Path
from fastapi.testclient import TestClient

from app.main import app


client = TestClient(app)


def test_health() -> None:
    """Health endpoint returns ok status."""
    resp = client.get("/health")
    assert resp.status_code == 200
    assert resp.json()["status"] == "ok"


def test_sample_upload_and_fl_rounds() -> None:
    """Sample CSV downloads, uploads cleanly, builds 7 nodes, and converges via FedAvg."""
    sample_resp = client.get("/dataset/sample")
    assert sample_resp.status_code == 200
    assert "node_id,timestamp,kwh,node_type" in sample_resp.text

    upload_resp = client.post(
        "/dataset/upload",
        files={"file": ("sample_energy.csv", sample_resp.content, "text/csv")},
    )
    assert upload_resp.status_code == 200
    payload = upload_resp.json()
    assert payload["node_count"] == 7
    assert payload["grid_capacity_kwh"] > 0

    env_resp = client.get("/environment")
    assert env_resp.status_code == 200
    assert env_resp.json()["initialized"] is True

    fl_resp = client.post("/fl/run", json={"rounds": 8})
    assert fl_resp.status_code == 200
    metrics = fl_resp.json()
    assert len(metrics["rounds"]) == 8
    assert metrics["rounds"][-1]["global_mae"] <= metrics["rounds"][0]["global_mae"]

    model_resp = client.get("/fl/model")
    assert model_resp.status_code == 200
    assert len(model_resp.json()["model_hash"]) == 64


def test_invalid_csv_returns_friendly_error() -> None:
    """Negative kWh and unknown node_type return structured 400 errors."""
    bad_csv = (
        "node_id,timestamp,kwh,node_type\n"
        "site_1,2026-03-01T00:00:00,-5.0,warehouse\n"
    )
    resp = client.post(
        "/dataset/upload",
        files={"file": ("bad.csv", bad_csv.encode("utf-8"), "text/csv")},
    )
    assert resp.status_code == 400
    detail = resp.json()["detail"]
    assert "validation failed" in detail["message"].lower()
    assert len(detail["details"]) >= 2
