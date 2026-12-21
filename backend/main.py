from datetime import datetime
from typing import List
from fastapi import FastAPI, Depends, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from sqlalchemy import create_engine, Column, Integer, String, Float, DateTime
from sqlalchemy.orm import sessionmaker, declarative_base, Session

SQLALCHEMY_DATABASE_URL = "sqlite:///./food_router.db"
engine = create_engine(
    SQLALCHEMY_DATABASE_URL, connect_args={"check_same_thread": False}
)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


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
    created_at = Column(DateTime, default=datetime.utcnow)


Base.metadata.create_all(bind=engine)


class BatchCreate(BaseModel):
    donor: str
    item: str
    portions: int
    dietary: str
    minsLeft: int
    address: str
    lat: float
    lng: float


class BatchOut(BaseModel):
    id: int
    donor: str
    item: str
    portions: int
    dietary: str
    minsLeft: int
    address: str
    lat: float
    lng: float
    status: str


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


def to_schema(row: FoodBatch) -> BatchOut:
    return BatchOut(
        id=row.id,
        donor=row.donor,
        item=row.item,
        portions=row.portions,
        dietary=row.dietary,
        minsLeft=row.mins_left,
        address=row.address,
        lat=row.lat,
        lng=row.lng,
        status=row.status,
    )


@app.get("/api/batches", response_model=List[BatchOut])
def list_batches(db: Session = Depends(get_db)):
    rows = db.query(FoodBatch).order_by(FoodBatch.id.desc()).all()
    if not rows:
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
            ),
        ]
        db.add_all(samples)
        db.commit()
        rows = db.query(FoodBatch).order_by(FoodBatch.id.desc()).all()
    return [to_schema(r) for r in rows]


@app.post("/api/batches", response_model=BatchOut)
def create_batch(payload: BatchCreate, db: Session = Depends(get_db)):
    batch = FoodBatch(
        donor=payload.donor,
        item=payload.item,
        portions=payload.portions,
        dietary=payload.dietary,
        mins_left=payload.minsLeft,
        address=payload.address,
        lat=payload.lat,
        lng=payload.lng,
        status="AVAILABLE",
    )
    db.add(batch)
    db.commit()
    db.refresh(batch)
    return to_schema(batch)


@app.post("/api/batches/{batch_id}/claim", response_model=BatchOut)
def claim_batch(batch_id: int, db: Session = Depends(get_db)):
    batch = db.query(FoodBatch).filter(FoodBatch.id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found")
    if batch.status == "CLAIMED":
        raise HTTPException(status_code=400, detail="Batch already claimed")
    batch.status = "CLAIMED"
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
    db.commit()
    db.refresh(batch)
    return to_schema(batch)
