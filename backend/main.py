from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import os
import secrets
from typing import List, Optional

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
import jwt
from pydantic import BaseModel, Field
from sqlalchemy import Column, DateTime, Float, Integer, String, create_engine, text
from sqlalchemy.orm import Session, declarative_base, sessionmaker

SQLALCHEMY_DATABASE_URL = os.getenv("SQLALCHEMY_DATABASE_URL", "sqlite:///./food_router.db")
JWT_SECRET = os.getenv("JWT_SECRET", "dev-surplus-food-router-secret-change-in-prod")
JWT_ALGORITHM = "HS256"
JWT_EXP_HOURS = 24

engine = create_engine(
    SQLALCHEMY_DATABASE_URL, connect_args={"check_same_thread": False}
)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def normalize_utc(dt: datetime | None) -> datetime:
    if dt is None:
        return utc_now()
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000)
    return f"{salt}${digest.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        salt, expected_hex = stored_hash.split("$", 1)
    except ValueError:
        return False
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000)
    return hmac.compare_digest(digest.hex(), expected_hex)


def create_access_token(user_id: int, email: str, role: str) -> str:
    payload = {
        "sub": str(user_id),
        "email": email,
        "role": role,
        "exp": utc_now() + timedelta(hours=JWT_EXP_HOURS),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=False)
    email = Column(String, unique=True, index=True, nullable=False)
    role = Column(String, default="Volunteer", nullable=False)
    password_hash = Column(String, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utc_now)


class FoodBatch(Base):
    __tablename__ = "food_batches"

    id = Column(Integer, primary_key=True, index=True)
    owner_donor_id = Column(Integer, index=True, nullable=True)
    donor = Column(String, nullable=False)
    item = Column(String, nullable=False)
    portions = Column(Integer, nullable=False)
    dietary = Column(String, nullable=False)
    mins_left = Column(Integer, nullable=False)
    address = Column(String, nullable=False)
    lat = Column(Float, nullable=False)
    lng = Column(Float, nullable=False)
    status = Column(String, default="AVAILABLE")
    claimed_by_user_id = Column(Integer, index=True, nullable=True)
    claimed_by = Column(String, nullable=True)
    claimed_at = Column(DateTime(timezone=True), nullable=True)
    delivered_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), default=utc_now)
    expires_at = Column(DateTime(timezone=True), nullable=True)


Base.metadata.create_all(bind=engine)


def ensure_columns() -> None:
    with engine.begin() as conn:
        cols = [row[1] for row in conn.execute(text("PRAGMA table_info(food_batches)"))]
        if "owner_donor_id" not in cols:
            conn.execute(text("ALTER TABLE food_batches ADD COLUMN owner_donor_id INTEGER"))
        if "expires_at" not in cols:
            conn.execute(text("ALTER TABLE food_batches ADD COLUMN expires_at DATETIME"))
        if "claimed_by_user_id" not in cols:
            conn.execute(text("ALTER TABLE food_batches ADD COLUMN claimed_by_user_id INTEGER"))
        if "claimed_by" not in cols:
            conn.execute(text("ALTER TABLE food_batches ADD COLUMN claimed_by VARCHAR"))
        if "claimed_at" not in cols:
            conn.execute(text("ALTER TABLE food_batches ADD COLUMN claimed_at DATETIME"))
        if "delivered_at" not in cols:
            conn.execute(text("ALTER TABLE food_batches ADD COLUMN delivered_at DATETIME"))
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


class SignupRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    email: str = Field(min_length=3, max_length=200)
    password: str = Field(min_length=6, max_length=128)
    role: str = Field(default="Volunteer")


class LoginRequest(BaseModel):
    email: str = Field(min_length=3, max_length=200)
    password: str = Field(min_length=1, max_length=128)


class UserOut(BaseModel):
    id: int
    name: str
    email: str
    role: str


class AuthResponse(BaseModel):
    accessToken: str
    tokenType: str = "bearer"
    user: UserOut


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
    ownerDonorId: Optional[int] = None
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
    claimedByUserId: Optional[int] = None
    claimedBy: Optional[str] = None
    claimedAt: Optional[str] = None
    deliveredAt: Optional[str] = None


app = FastAPI(title="Surplus Food Router API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:5174",
        "http://127.0.0.1:5174",
    ],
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


def get_current_user(
    authorization: Optional[str] = Header(default=None),
    db: Session = Depends(get_db),
) -> User:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Missing or invalid Authorization header")
    token = authorization.split(" ", 1)[1].strip()
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
        user_id = int(payload["sub"])
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid or expired token")

    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=401, detail="User not found")
    return user


def require_role(required_role: str):
    def _dependency(current_user: User = Depends(get_current_user)) -> User:
        if current_user.role != required_role:
            raise HTTPException(
                status_code=403,
                detail=f"{required_role} role required for this action",
            )
        return current_user

    return _dependency


require_donor = require_role("Donor")
require_volunteer = require_role("Volunteer")


def expire_overdue_batches(db: Session) -> int:
    now = utc_now()
    rows = db.query(FoodBatch).filter(FoodBatch.status == "AVAILABLE").all()
    deleted_count = 0
    for row in rows:
        if row.expires_at is None:
            base_time = normalize_utc(row.created_at)
            row.expires_at = base_time + timedelta(minutes=max(1, row.mins_left or 60))
        if normalize_utc(row.expires_at) <= now:
            db.delete(row)
            deleted_count += 1
    if deleted_count:
        db.commit()
    return deleted_count


def to_schema(row: FoodBatch) -> BatchOut:
    now = utc_now()
    expires_at = normalize_utc(row.expires_at)
    remaining_seconds = max(0, int((expires_at - now).total_seconds()))
    mins_left = (
        0
        if row.status in ("EXPIRED", "DELIVERED")
        else max(0, (remaining_seconds + 59) // 60)
    )
    return BatchOut(
        id=row.id,
        ownerDonorId=row.owner_donor_id,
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
        claimedByUserId=row.claimed_by_user_id,
        claimedBy=row.claimed_by,
        claimedAt=normalize_utc(row.claimed_at).isoformat() if row.claimed_at else None,
        deliveredAt=normalize_utc(row.delivered_at).isoformat() if row.delivered_at else None,
    )


def assert_claim_owner(batch: FoodBatch, current_user: User) -> None:
    if batch.claimed_by_user_id is None or batch.claimed_by_user_id != current_user.id:
        raise HTTPException(
            status_code=403,
            detail="Only the volunteer who claimed this batch can modify it",
        )


@app.post("/api/auth/signup", response_model=AuthResponse)
def signup(payload: SignupRequest, db: Session = Depends(get_db)):
    email = payload.email.strip().lower()
    role = payload.role if payload.role in ("Volunteer", "Donor") else "Volunteer"

    existing = db.query(User).filter(User.email == email).first()
    if existing:
        raise HTTPException(status_code=409, detail="An account with this email already exists")

    user = User(
        name=payload.name.strip(),
        email=email,
        role=role,
        password_hash=hash_password(payload.password),
    )
    db.add(user)
    db.commit()
    db.refresh(user)

    token = create_access_token(user.id, user.email, user.role)
    return AuthResponse(
        accessToken=token,
        user=UserOut(id=user.id, name=user.name, email=user.email, role=user.role),
    )


@app.post("/api/auth/login", response_model=AuthResponse)
def login(payload: LoginRequest, db: Session = Depends(get_db)):
    email = payload.email.strip().lower()
    user = db.query(User).filter(User.email == email).first()
    if not user or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Invalid email or password")

    token = create_access_token(user.id, user.email, user.role)
    return AuthResponse(
        accessToken=token,
        user=UserOut(id=user.id, name=user.name, email=user.email, role=user.role),
    )


@app.get("/api/auth/me", response_model=UserOut)
def get_me(current_user: User = Depends(get_current_user)):
    return UserOut(
        id=current_user.id,
        name=current_user.name,
        email=current_user.email,
        role=current_user.role,
    )


@app.get("/api/batches", response_model=List[BatchOut])
def list_batches(db: Session = Depends(get_db)):
    expire_overdue_batches(db)
    rows = db.query(FoodBatch).order_by(FoodBatch.id.desc()).all()
    return [to_schema(r) for r in rows]


@app.post("/api/batches/expire-check")
def run_expire_check(db: Session = Depends(get_db)):
    deleted_count = expire_overdue_batches(db)
    return {"deletedCount": deleted_count, "checkedAt": utc_now().isoformat()}


@app.post("/api/batches", response_model=BatchOut)
def create_batch(
    payload: BatchCreate,
    current_user: User = Depends(require_donor),
    db: Session = Depends(get_db),
):
    mins = max(1, payload.minsLeft)
    expires_at = utc_now() + timedelta(minutes=mins)
    donor_name = payload.donor.strip() or current_user.name
    batch = FoodBatch(
        owner_donor_id=current_user.id,
        donor=donor_name,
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
    current_user: User = Depends(require_volunteer),
    db: Session = Depends(get_db),
):
    expire_overdue_batches(db)
    batch = db.query(FoodBatch).filter(FoodBatch.id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found")
    if batch.status == "EXPIRED":
        raise HTTPException(status_code=400, detail="Batch has expired and cannot be claimed")
    if batch.status == "DELIVERED":
        raise HTTPException(status_code=400, detail="Batch has already been delivered")
    if batch.status == "CLAIMED":
        raise HTTPException(status_code=400, detail="Batch already claimed")

    requested_name = (payload.volunteerName or "").strip() if payload else ""
    batch.status = "CLAIMED"
    batch.claimed_by_user_id = current_user.id
    batch.claimed_by = requested_name or current_user.name
    batch.claimed_at = utc_now()
    db.commit()
    db.refresh(batch)
    return to_schema(batch)


@app.post("/api/batches/{batch_id}/release", response_model=BatchOut)
def release_batch(
    batch_id: int,
    current_user: User = Depends(require_volunteer),
    db: Session = Depends(get_db),
):
    batch = db.query(FoodBatch).filter(FoodBatch.id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found")
    if batch.status != "CLAIMED":
        raise HTTPException(status_code=400, detail="Batch is not currently claimed")

    assert_claim_owner(batch, current_user)

    expires_at = normalize_utc(batch.expires_at)
    if expires_at <= utc_now():
        db.delete(batch)
        db.commit()
        raise HTTPException(status_code=410, detail="Batch window expired and was removed")

    batch.status = "AVAILABLE"
    batch.claimed_by_user_id = None
    batch.claimed_by = None
    batch.claimed_at = None
    db.commit()
    db.refresh(batch)
    return to_schema(batch)


@app.post("/api/batches/{batch_id}/deliver", response_model=BatchOut)
def deliver_batch(
    batch_id: int,
    current_user: User = Depends(require_volunteer),
    db: Session = Depends(get_db),
):
    batch = db.query(FoodBatch).filter(FoodBatch.id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found")
    if batch.status == "DELIVERED":
        return to_schema(batch)
    if batch.status != "CLAIMED":
        raise HTTPException(status_code=400, detail="Only claimed batches can be marked delivered")

    assert_claim_owner(batch, current_user)

    batch.status = "DELIVERED"
    batch.delivered_at = utc_now()
    db.commit()
    db.refresh(batch)
    return to_schema(batch)
