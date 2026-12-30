"""Stage 3 integration tests verifying ml-service posts valid blocks to ledger-service."""

from unittest.mock import patch
from fastapi.testclient import TestClient

from app.main import app


client = TestClient(app)


def test_fl_and_negotiation_post_ledger_blocks() -> None:
    """Verify FL rounds post MODEL_UPDATE (no raw data) and negotiations post decisions/txs."""
    sample_resp = client.get("/dataset/sample")
    assert sample_resp.status_code == 200
    upload_resp = client.post(
        "/dataset/upload",
        files={"file": ("sample_energy.csv", sample_resp.content, "text/csv")},
    )
    assert upload_resp.status_code == 200

    recorded_calls = []
    next_index = {"val": 1}

    def fake_post_block(block_type: str, payload: dict, validator_id: str) -> int:
        idx = next_index["val"]
        next_index["val"] += 1
        recorded_calls.append((block_type, payload, validator_id, idx))
        return idx

    with patch("app.services.ledger_client.post_block", side_effect=fake_post_block):
        fl_resp = client.post("/fl/round", json={})
        assert fl_resp.status_code == 200
        assert fl_resp.json()["ledger_block_index"] == 1

        neg_resp = client.post("/negotiate", json={"target_hour": 18, "prefer_gemini": False})
        assert neg_resp.status_code == 200
        assert neg_resp.json()["ledger_block_index"] == 2

    assert [c[0] for c in recorded_calls] == [
        "MODEL_UPDATE",
        "NEGOTIATION_DECISION",
        "ENERGY_TRANSACTION",
    ]
    model_payload = recorded_calls[0][1]
    assert "model_hash" in model_payload
    assert "raw_data" not in model_payload
    assert recorded_calls[0][2] == "validator_fl_aggregator"
    assert recorded_calls[1][2] == "validator_grid_coordinator"
