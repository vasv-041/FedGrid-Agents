"""Stage 2 verification tests for multi-agent negotiation, fallback, and policy sensitivity."""

from fastapi.testclient import TestClient

from app.main import app


client = TestClient(app)


def _ensure_environment() -> None:
    """Upload sample CSV so environment nodes exist before negotiation tests."""
    sample_resp = client.get("/dataset/sample")
    assert sample_resp.status_code == 200
    upload_resp = client.post(
        "/dataset/upload",
        files={"file": ("sample_energy.csv", sample_resp.content, "text/csv")},
    )
    assert upload_resp.status_code == 200


def test_negotiate_fallback_respects_capacity_and_stores_history() -> None:
    """Fallback negotiation resolves bids within grid_capacity_kwh and saves history."""
    _ensure_environment()

    neg_resp = client.post(
        "/negotiate",
        json={"target_hour": 18, "prefer_gemini": False},
    )
    assert neg_resp.status_code == 200
    data = neg_resp.json()
    assert data["mode"] == "fallback"
    assert len(data["bids"]) == 7
    assert len(data["schedule"]) == 7

    decision = data["coordinator_decision"]
    assert decision["peak_slot_load_kwh"] <= decision["grid_capacity_kwh"]
    for slot_load in decision["slot_totals_kwh"].values():
        assert slot_load <= decision["grid_capacity_kwh"]

    history_resp = client.get("/negotiations")
    assert history_resp.status_code == 200
    assert len(history_resp.json()) >= 1
    assert history_resp.json()[0]["id"] == data["id"]


def test_policy_change_alters_negotiation_outcome() -> None:
    """Updating a node's policy measurably changes its bid and schedule."""
    _ensure_environment()

    target_node = "mall_central_01"

    p1_resp = client.put(f"/nodes/{target_node}/policy", json={"policy": "green_first"})
    assert p1_resp.status_code == 200
    assert p1_resp.json()["policy"] == "green_first"

    round_1 = client.post("/negotiate", json={"target_hour": 14, "prefer_gemini": False}).json()
    bid_1 = next(b for b in round_1["bids"] if b["node_id"] == target_node)

    p2_resp = client.put(f"/nodes/{target_node}/policy", json={"policy": "battery_preserving"})
    assert p2_resp.status_code == 200
    assert p2_resp.json()["policy"] == "battery_preserving"

    round_2 = client.post("/negotiate", json={"target_hour": 14, "prefer_gemini": False}).json()
    bid_2 = next(b for b in round_2["bids"] if b["node_id"] == target_node)

    assert bid_1["policy"] != bid_2["policy"]
    assert bid_1["battery_discharge_offer_kwh"] != bid_2["battery_discharge_offer_kwh"]
    assert bid_1["requested_kwh"] != bid_2["requested_kwh"]
    assert bid_1["preferred_slots"] != bid_2["preferred_slots"]
