[![Backend Tests](https://github.com/chennareddysravanthi7-ops/surplus-food-router/actions/workflows/backend-tests.yml/badge.svg)](https://github.com/chennareddysravanthi7-ops/surplus-food-router/actions/workflows/backend-tests.yml)
[![Frontend Build](https://github.com/chennareddysravanthi7-ops/surplus-food-router/actions/workflows/frontend-build.yml/badge.svg)](https://github.com/chennareddysravanthi7-ops/surplus-food-router/actions/workflows/frontend-build.yml)

# Surplus Food Router

A full-stack food rescue and pickup logistics board that connects surplus food donors with volunteers using live map pins and multi-stop road routing.

## Tech Stack
- **Frontend:** React, Vite, Tailwind CSS, Leaflet (`react-leaflet`), Lucide Icons
- **Backend:** Python, FastAPI, SQLAlchemy, SQLite
- **Routing:** Open Source Routing Machine (OSRM) public driving API

## Features
- **Live Batch Management:** Post new surplus food batches with dietary tags, portion counts, expiry windows, and locations.
- **Persistent Claims:** Claim and release pickup batches backed by SQLite so state survives page refreshes.
- **Multi-Stop OSRM Routing:** Automatically calculates and renders a driving polyline with total distance (km) and ETA (minutes) whenever 2 or more batches are claimed.

## Local Setup

### 1. Backend (FastAPI)
- `cd backend`
- `python3 -m venv venv`
- `./venv/bin/pip install fastapi uvicorn sqlalchemy pydantic`
- `./venv/bin/uvicorn main:app --reload`

API docs run at `[http://127.0.0.1:8000/docs](http://127.0.0.1:8000/docs)`.

### 2. Frontend (React + Vite)
- `cd frontend`
- `npm install`
- `npm run dev`

App runs at `http://localhost:5173`.

## API Endpoints
- `GET /api/batches` — List all batches (auto-seeds sample data if empty)
- `POST /api/batches` — Create a new surplus food batch
- `POST /api/batches/{batch_id}/claim` — Claim an available batch
- `POST /api/batches/{batch_id}/release` — Release a claimed batch back to available
