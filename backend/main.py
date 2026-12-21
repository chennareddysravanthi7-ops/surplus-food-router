from datetime import datetime, timedelta, timezone
from typing import List, Optional
from fastapi import FastAPI, Depends, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from sqlalchemy import create_engine, Column, Integer, String, Float, DateTime, text
from sqlalchemy.orm import sessionmaker, declarative_base, Session

SQLALCHEMY_DATABASE_URL = "sqlite:///./food_router.db"
engine = create_engine(
    SQLALCHEMY_DATABASE_URL, connect_args={"check_same_thread": False}
)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


class FoodBatch(Base):
    __tablename__ = "food_batches"

    id = Column(Integer, primary_key=True, index=True)
    donor = Column(String, nullable=False)
    item = Column(String, nullable=False)
    portions = Column(Integer, nullable=False)
    dietary = Column(String, nullable=False)
    mins_left = Column(Integer, nullable=False)
    address = Column(String, nullable=False)
    lat = Column(Float, nullable=False)
    lng = Column(Float, nullable=False)
    status = Column(String, default="AVAILABLE")
    claimed_by = Column(String, nullable=True)
    claimed_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), default=utc_now)
    expires_at = Column(DateTime(timezone=True), nullable=True)


Base.metadata.create_all(bind=engine)


def ensure_columns() -> None:
    with engine.begin() as conn:
        cols = [row[1] for row in conn.execute(text("PRAGMA table_info(food_batches)"))]
        if "expires_at" not in cols:
            conn.execute(text("ALTER TABLE food_batches ADD COLUMN expires_at DATETIME"))
        if "claimed_by" not in cols:
            conn.execute(text("ALTER TABLE food_batches ADD COLUMN claimed_by VARCHAR"))
        if "claimed_at" not in cols:
            conn.execute(text("ALTER TABLE food_batches ADD COLUMN claimed_at DATETIME"))
        conn.execute(
            text(
                """
                UPDATE food_batches
                SET expires_at = datetime(
                    COALESCE(created_at, CURRENT_TIMESTAMP),
                    '+' || COALESCE(mins_left, 60) || ' minutes'
                )
                WHERE expires_at IS NULL
                """
            )
        )


ensure_columns()


class BatchCreate(BaseModel):
    donor: str
    item: str
    portions: int
    dietary: str
    minsLeft: int
    address: str
    lat: float
    lng: float


class ClaimRequest(BaseModel):
    volunteerName: Optional[str] = None


class BatchOut(BaseModel):
    id: int
    donor: str
    item: str
    portions: int
    dietary: str
    minsLeft: int
    secondsLeft: int
    expiresAt: str
    address: str
    lat: float
    lng: float
    status: str
    claimedBy: Optional[str] = None
    claimedAt: Optional[str] = None


app = FastAPI(title="Surplus Food Router API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def normalize_utc(dt: datetime | None) -> datetime:
    if dt is None:
        return utc_now()
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def expire_overdue_batches(db: Session) -> int:
    now = utc_now()
    rows = db.query(FoodBatch).filter(FoodBatch.status == "AVAILABLE").all()
    expired_count = 0
    for row in rows:
        if row.expires_at is None:
            base_time = normalize_utc(row.created_at)
            row.expires_at = base_time + timedelta(minutes=max(1, row.mins_left or 60))
        if normalize_utc(row.expires_at) <= now:
            row.status = "EXPIRED"
            row.mins_left = 0
            expired_count += 1
    if expired_count:
        db.commit()
    return expired_count


def to_schema(row: FoodBatch) -> BatchOut:
    now = utc_now()
    expires_at = normalize_utc(row.expires_at)
    remaining_seconds = max(0, int((expires_at - now).total_seconds()))
    mins_left = 0 if row.status == "EXPIRED" else max(0, (remaining_seconds + 59) // 60)
    return BatchOut(
        id=row.id,
        donor=row.donor,
        item=row.item,
        portions=row.portions,
        dietary=row.dietary,
        minsLeft=mins_left,
        secondsLeft=remaining_seconds,
        expiresAt=expires_at.isoformat(),
        address=row.address,
        lat=row.lat,
        lng=row.lng,
        status=row.status,
        claimedBy=row.claimed_by,
        claimedAt=normalize_utc(row.claimed_at).isoformat() if row.claimed_at else None,
    )


@app.get("/api/batches", response_model=List[BatchOut])
def list_batches(db: Session = Depends(get_db)):
    rows = db.query(FoodBatch).order_by(FoodBatch.id.desc()).all()
    if not rows:
        now = utc_now()
        samples = [
            FoodBatch(
                donor="Sri Lakshmi Bakery",
                item="Fresh Veg Puffs & Bread Loaves",
                portions=24,
                dietary="Veg",
                mins_left=45,
                address="Mount Poonamallee Rd, Porur",
                lat=13.0382,
                lng=80.1565,
                status="AVAILABLE",
                expires_at=now + timedelta(minutes=45),
            ),
            FoodBatch(
                donor="Greenfield Hostel Mess",
                item="Steamed Rice & Sambar Trays",
                portions=40,
                dietary="Veg",
                mins_left=25,
                address="Ramapuram Main Rd, Chennai",
                lat=13.0317,
                lng=80.1817,
                status="AVAILABLE",
                expires_at=now + timedelta(minutes=25),
            ),
            FoodBatch(
                donor="Harbor Convention Hall",
                item="Packed Buffet Meals (Sealed)",
                portions=60,
                dietary="Mixed",
                mins_left=80,
                address="Valasaravakkam Arcot Rd",
                lat=13.0405,
                lng=80.1723,
                status="AVAILABLE",
                expires_at=now + timedelta(minutes=80),
            ),
        ]
        db.add_all(samples)
        db.commit()
        rows = db.query(FoodBatch).order_by(FoodBatch.id.desc()).all()

    expire_overdue_batches(db)
    rows = db.query(FoodBatch).order_by(FoodBatch.id.desc()).all()
    return [to_schema(r) for r in rows]


@app.post("/api/batches/expire-check")
def run_expire_check(db: Session = Depends(get_db)):
    expired_count = expire_overdue_batches(db)
    return {"expiredCount": expired_count, "checkedAt": utc_now().isoformat()}


@app.post("/api/batches", response_model=BatchOut)
def create_batch(payload: BatchCreate, db: Session = Depends(get_db)):
    mins = max(1, payload.minsLeft)
    expires_at = utc_now() + timedelta(minutes=mins)
    batch = FoodBatch(
        donor=payload.donor,
        item=payload.item,
        portions=payload.portions,
        dietary=payload.dietary,
        mins_left=mins,
        address=payload.address,
        lat=payload.lat,
        lng=payload.lng,
        status="AVAILABLE",
        expires_at=expires_at,
    )
    db.add(batch)
    db.commit()
    db.refresh(batch)
    return to_schema(batch)


@app.post("/api/batches/{batch_id}/claim", response_model=BatchOut)
def claim_batch(
    batch_id: int,
    payload: Optional[ClaimRequest] = None,
    db: Session = Depends(get_db),
):
    expire_overdue_batches(db)
    batch = db.query(FoodBatch).filter(FoodBatch.id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found")
    if batch.status == "EXPIRED":
        raise HTTPException(status_code=400, detail="Batch has expired and cannot be claimed")
    if batch.status == "CLAIMED":
        raise HTTPException(status_code=400, detail="Batch already claimed")

    volunteer = (payload.volunteerName or "").strip() if payload else ""
    batch.status = "CLAIMED"
    batch.claimed_by = volunteer or "Volunteer"
    batch.claimed_at = utc_now()
    db.commit()
    db.refresh(batch)
    return to_schema(batch)


@app.post("/api/batches/{batch_id}/release", response_model=BatchOut)
def release_batch(batch_id: int, db: Session = Depends(get_db)):
    batch = db.query(FoodBatch).filter(FoodBatch.id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found")
    if batch.status != "CLAIMED":
        raise HTTPException(status_code=400, detail="Batch is not currently claimed")
    batch.status = "AVAILABLE"
    batch.claimed_by = None
    batch.claimed_at = None
    expire_overdue_batches(db)
    db.commit()
    db.refresh(batch)
    return to_schema(batch)
