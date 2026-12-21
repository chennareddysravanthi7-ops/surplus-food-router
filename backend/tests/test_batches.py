from datetime import datetime, timedelta, timezone
from pathlib import Path
import sys

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


@pytest.fixture()
def client(tmp_path, monkeypatch):
    db_path = tmp_path / "test_food_router.db"
    monkeypatch.chdir(BACKEND_DIR)
    monkeypatch.setenv("SQLALCHEMY_DATABASE_URL", f"sqlite:///{db_path}")

    import main as main_module

    engine = create_engine(
        f"sqlite:///{db_path}", connect_args={"check_same_thread": False}
    )
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    main_module.Base.metadata.create_all(bind=engine)

    def override_get_db():
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    main_module.app.dependency_overrides[main_module.get_db] = override_get_db
    monkeypatch.setattr(main_module, "SessionLocal", TestingSessionLocal)

    with TestClient(main_module.app) as test_client:
        yield test_client, main_module, TestingSessionLocal

    main_module.app.dependency_overrides.clear()


def test_list_batches_seeds_samples(client):
    test_client, _, _ = client
    res = test_client.get("/api/batches")
    assert res.status_code == 200
    batches = res.json()
    assert len(batches) == 3
    assert all(b["status"] == "AVAILABLE" for b in batches)


def test_create_batch_and_volunteer_claim_flow(client):
    test_client, _, _ = client

    create_res = test_client.post(
        "/api/batches",
        json={
            "donor": "Annapoorna Bakery",
            "item": "15 boxes of veg biryani",
            "portions": 15,
            "dietary": "Veg",
            "minsLeft": 60,
            "address": "Porur Junction, Chennai",
            "lat": 13.037,
            "lng": 80.17,
        },
    )
    assert create_res.status_code == 200
    batch = create_res.json()
    batch_id = batch["id"]
    assert batch["status"] == "AVAILABLE"
    assert batch["claimedBy"] is None

    claim_res = test_client.post(
        f"/api/batches/{batch_id}/claim",
        json={"volunteerName": "Sravanthi"},
    )
    assert claim_res.status_code == 200
    claimed = claim_res.json()
    assert claimed["status"] == "CLAIMED"
    assert claimed["claimedBy"] == "Sravanthi"
    assert claimed["claimedAt"] is not None

    # Double claim should fail with 400
    dup_res = test_client.post(
        f"/api/batches/{batch_id}/claim",
        json={"volunteerName": "Other Volunteer"},
    )
    assert dup_res.status_code == 400

    # Release clears claim and resets status
    release_res = test_client.post(f"/api/batches/{batch_id}/release")
    assert release_res.status_code == 200
    released = release_res.json()
    assert released["status"] == "AVAILABLE"
    assert released["claimedBy"] is None
    assert released["claimedAt"] is None


def test_overdue_unclaimed_batch_expires_and_blocks_claim(client):
    test_client, main_module, SessionLocal = client

    create_res = test_client.post(
        "/api/batches",
        json={
            "donor": "Test Mess",
            "item": "Idli Trays",
            "portions": 20,
            "dietary": "Veg",
            "minsLeft": 15,
            "address": "Valasaravakkam, Chennai",
            "lat": 13.0405,
            "lng": 80.1723,
        },
    )
    assert create_res.status_code == 200
    batch_id = create_res.json()["id"]

    # Backdate expires_at in SQLite to simulate an overdue batch
    db = SessionLocal()
    try:
        row = db.query(main_module.FoodBatch).filter(main_module.FoodBatch.id == batch_id).first()
        row.expires_at = datetime.now(timezone.utc) - timedelta(minutes=2)
        db.commit()
    finally:
        db.close()

    check_res = test_client.post("/api/batches/expire-check")
    assert check_res.status_code == 200
    assert check_res.json()["expiredCount"] >= 1

    list_res = test_client.get("/api/batches")
    target = next(b for b in list_res.json() if b["id"] == batch_id)
    assert target["status"] == "EXPIRED"
    assert target["secondsLeft"] == 0

    claim_res = test_client.post(
        f"/api/batches/{batch_id}/claim",
        json={"volunteerName": "Volunteer A"},
    )
    assert claim_res.status_code == 400
