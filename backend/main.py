import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MapContainer, TileLayer, Marker, Popup, Polyline } from 'react-leaflet';
import {
  Clock,
  MapPin,
  Package,
  CheckCircle2,
  Navigation,
  Utensils,
  Plus,
  X,
  Route,
  AlertTriangle,
  UserCheck,
} from 'lucide-react';
import L from 'leaflet';
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png';
import markerIcon from 'leaflet/dist/images/marker-icon.png';
import markerShadow from 'leaflet/dist/images/marker-shadow.png';

delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: markerIcon2x,
  iconUrl: markerIcon,
  shadowUrl: markerShadow,
});

const API_URL = 'http://127.0.0.1:8000/api/batches';
const VOLUNTEER_STORAGE_KEY = 'surplus_router_volunteer_name';

function formatCountdown(expiresAt) {
  if (!expiresAt) return '00:00';
  const diffSec = Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000));
  const hours = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;

  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export default function App() {
  const [batches, setBatches] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [routeCoords, setRouteCoords] = useState([]);
  const [routeStats, setRouteStats] = useState(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [dietaryFilter, setDietaryFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [volunteerName, setVolunteerName] = useState(
    () => localStorage.getItem(VOLUNTEER_STORAGE_KEY) || ''
  );
  const expirySyncInFlight = useRef(false);

  const [formData, setFormData] = useState({
    donor: '',
    item: '',
    portions: 20,
    dietary: 'Veg',
    minsLeft: 60,
    address: '',
  });

  const loadBatches = useCallback(async () => {
    const res = await fetch(API_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    setBatches(data);
    setSelectedId((prev) => (prev ?? (data.length > 0 ? data[0].id : null)));
    setErrorMsg('');
  }, []);

  useEffect(() => {
    loadBatches().catch((err) => {
      console.error('Failed to load batches:', err);
      setErrorMsg('Cannot load batches from FastAPI (http://127.0.0.1:8000). Check uvicorn.');
    });
  }, [loadBatches]);

  useEffect(() => {
    localStorage.setItem(VOLUNTEER_STORAGE_KEY, volunteerName);
  }, [volunteerName]);

  useEffect(() => {
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const syncExpiredBatches = useCallback(async () => {
    if (expirySyncInFlight.current) return;
    expirySyncInFlight.current = true;
    try {
      await fetch(`${API_URL}/expire-check`, { method: 'POST' });
      await loadBatches();
    } catch (err) {
      console.error('Expiry sync failed:', err);
    } finally {
      expirySyncInFlight.current = false;
    }
  }, [loadBatches]);

  useEffect(() => {
    const hasOverdueAvailable = batches.some(
      (b) => b.status === 'AVAILABLE' && b.expiresAt && new Date(b.expiresAt).getTime() <= nowTick
    );
    if (hasOverdueAvailable) {
      syncExpiredBatches();
    }
  }, [batches, nowTick, syncExpiredBatches]);

  const claimedBatches = useMemo(
    () => batches.filter((b) => b.status === 'CLAIMED'),
    [batches]
  );

  const availableCount = useMemo(
    () => batches.filter((b) => b.status === 'AVAILABLE').length,
    [batches]
  );

  const expiredCount = useMemo(
    () => batches.filter((b) => b.status === 'EXPIRED').length,
    [batches]
  );

  const filteredBatches = useMemo(() => {
    return batches.filter((b) => {
      const matchesDietary = dietaryFilter === 'ALL' || b.dietary === dietaryFilter;
      const matchesStatus = statusFilter === 'ALL' || b.status === statusFilter;
      return matchesDietary && matchesStatus;
    });
  }, [batches, dietaryFilter, statusFilter]);

  useEffect(() => {
    if (claimedBatches.length < 2) {
      setRouteCoords([]);
      setRouteStats(null);
      return;
    }

    const controller = new AbortController();
    const coordsParam = claimedBatches.map((b) => `${b.lng},${b.lat}`).join(';');
    const url = `https://router.project-osrm.org/route/v1/driving/${coordsParam}?overview=full&geometries=geojson`;

    setRouteLoading(true);
    fetch(url, { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`OSRM HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => {
        const route = data.routes?.[0];
        if (!route) return;
        const positions = route.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
        setRouteCoords(positions);
        setRouteStats({
          stops: claimedBatches.length,
          distanceKm: (route.distance / 1000).toFixed(1),
          etaMins: Math.max(1, Math.round(route.duration / 60)),
        });
      })
      .catch((err) => {
        if (err.name !== 'AbortError') {
          console.error('OSRM routing error:', err);
          setRouteCoords([]);
          setRouteStats(null);
        }
      })
      .finally(() => setRouteLoading(false));

    return () => controller.abort();
  }, [claimedBatches]);

  const handleClaim = async (id) => {
    const trimmed = volunteerName.trim();
    if (!trimmed) {
      alert('Enter your volunteer name first so the claim can be tracked.');
      return;
    }
    try {
      const res = await fetch(`${API_URL}/${id}/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ volunteerName: trimmed }),
      });
      if (!res.ok) {
        const text = await res.text();
        alert(`Claim failed (${res.status}): ${text}`);
        await loadBatches();
        return;
      }
      const updated = await res.json();
      setBatches((prev) => prev.map((b) => (b.id === id ? updated : b)));
    } catch (err) {
      console.error('Failed to claim batch:', err);
      alert('Network error claiming batch. Is uvicorn running?');
    }
  };

  const handleRelease = async (id) => {
    try {
      const res = await fetch(`${API_URL}/${id}/release`, { method: 'POST' });
      if (!res.ok) {
        const text = await res.text();
        alert(`Release failed (${res.status}): ${text}`);
        return;
      }
      const updated = await res.json();
      setBatches((prev) => prev.map((b) => (b.id === id ? updated : b)));
    } catch (err) {
      console.error('Failed to release batch:', err);
      alert('Network error releasing batch. Is uvicorn running?');
    }
  };

  const handleAddBatch = async (e) => {
    e.preventDefault();
    if (!formData.donor.trim() || !formData.item.trim()) return;

    const payload = {
      donor: formData.donor,
      item: formData.item,
      portions: Number(formData.portions),
      dietary: formData.dietary,
      minsLeft: Number(formData.minsLeft),
      address: formData.address || 'Porur, Chennai',
      lat: 13.037 + (Math.random() - 0.5) * 0.02,
      lng: 80.17 + (Math.random() - 0.5) * 0.02,
    };

    try {
      const res = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const text = await res.text();
        alert(`Publish failed (${res.status}): ${text}`);
        return;
      }
      const created = await res.json();
      setBatches((prev) => [created, ...prev]);
      setSelectedId(created.id);
      setFormData({
        donor: '',
        item: '',
        portions: 20,
        dietary: 'Veg',
        minsLeft: 60,
        address: '',
      });
      setIsModalOpen(false);
    } catch (err) {
      console.error('Failed to add batch:', err);
      alert('Network error publishing batch. Is uvicorn running?');
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      <header className="bg-emerald-700 text-white px-6 py-4 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="bg-white/15 p-2 rounded-lg">
            <Utensils className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight">Surplus Food Router</h1>
            <p className="text-xs text-emerald-100">Open-Source Live Food Rescue Board</p>
          </div>
        </div>

        <div className="flex items-center gap-3 text-sm">
          <span className="bg-emerald-800/70 px-3 py-1.5 rounded-full font-medium hidden sm:inline">
            {availableCount} Available
          </span>
          <span className="bg-white text-emerald-800 px-3 py-1.5 rounded-full font-semibold hidden sm:inline">
            {claimedBatches.length} Claimed
          </span>
          <span className="bg-rose-900/70 text-rose-100 px-3 py-1.5 rounded-full font-medium hidden md:inline">
            {expiredCount} Expired
          </span>
          <button
            onClick={() => setIsModalOpen(true)}
            className="flex items-center gap-1.5 bg-amber-400 hover:bg-amber-300 text-slate-900 font-semibold px-4 py-2 rounded-lg transition cursor-pointer shadow-sm"
          >
            <Plus className="w-4 h-4" /> Post Batch
          </button>
        </div>
      </header>

      {errorMsg && (
        <div className="bg-red-600 text-white text-sm px-6 py-2.5 font-medium">
          {errorMsg}
        </div>
      )}

      <main className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-0">
        <section className="lg:col-span-5 xl:col-span-4 p-4 overflow-y-auto max-h-[calc(100vh-72px)] space-y-3 border-r border-slate-200 bg-white">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500">
              Nearby Active Batches ({filteredBatches.length})
            </h2>
            <span className="text-xs text-emerald-600 flex items-center gap-1 font-medium">
              <Navigation className="w-3.5 h-3.5" /> Live API
            </span>
          </div>

          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
            <div className="flex items-center gap-2">
              <UserCheck className="w-4 h-4 text-emerald-700 shrink-0" />
              <input
                type="text"
                placeholder="Volunteer / NGO name for claims..."
                value={volunteerName}
                onChange={(e) => setVolunteerName(e.target.value)}
                className="w-full px-2.5 py-1.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {['ALL', 'Veg', 'Non-Veg', 'Mixed'].map((diet) => (
                <button
                  key={diet}
                  onClick={() => setDietaryFilter(diet)}
                  className={`px-2.5 py-1 rounded-full font-medium transition cursor-pointer ${
                    dietaryFilter === diet
                      ? 'bg-emerald-700 text-white'
                      : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {diet === 'ALL' ? 'All Diet' : diet}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {['ALL', 'AVAILABLE', 'CLAIMED', 'EXPIRED'].map((status) => (
                <button
                  key={status}
                  onClick={() => setStatusFilter(status)}
                  className={`px-2.5 py-1 rounded-full font-medium transition cursor-pointer ${
                    statusFilter === status
                      ? 'bg-slate-900 text-white'
                      : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {status === 'ALL' ? 'All Status' : status}
                </button>
              ))}
            </div>
          </div>

          {filteredBatches.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500 border border-dashed border-slate-300 rounded-xl">
              No batches match the current filters.
            </div>
          ) : (
            filteredBatches.map((batch) => {
              const remainingMs = batch.expiresAt
                ? Math.max(0, new Date(batch.expiresAt).getTime() - nowTick)
                : 0;
              const isExpired =
                batch.status === 'EXPIRED' || (batch.status === 'AVAILABLE' && remainingMs === 0);
              const isUrgent = batch.status === 'AVAILABLE' && remainingMs <= 30 * 60 * 1000;
              const isSelected = batch.id === selectedId;

              return (
                <div
                  key={batch.id}
                  onClick={() => setSelectedId(batch.id)}
                  className={`p-4 rounded-xl border transition cursor-pointer ${
                    isSelected
                      ? 'border-emerald-500 ring-2 ring-emerald-100 bg-emerald-50/30'
                      : isExpired
                      ? 'border-rose-200 bg-rose-50/40 opacity-85'
                      : 'border-slate-200 hover:border-slate-300 bg-white'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="font-semibold text-slate-900">{batch.item}</h3>
                      <p className="text-sm text-slate-600">{batch.donor}</p>
                    </div>
                    <span
                      className={`text-xs font-semibold px-2.5 py-1 rounded-full whitespace-nowrap tabular-nums ${
                        batch.status === 'CLAIMED'
                          ? 'bg-emerald-100 text-emerald-800'
                          : isExpired
                          ? 'bg-rose-100 text-rose-800'
                          : isUrgent
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-sky-100 text-sky-800'
                      }`}
                    >
                      {batch.status === 'CLAIMED'
                        ? 'Claimed'
                        : isExpired
                        ? 'EXPIRED'
                        : formatCountdown(batch.expiresAt)}
                    </span>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                    <span className="flex items-center gap-1">
                      <Package className="w-3.5 h-3.5 text-slate-400" />
                      {batch.portions} portions
                    </span>
                    <span className="flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5 text-slate-400" />
                      {batch.dietary}
                    </span>
                    <span className="flex items-center gap-1">
                      <MapPin className="w-3.5 h-3.5 text-slate-400" />
                      {batch.address}
                    </span>
                  </div>

                  {batch.status === 'CLAIMED' && batch.claimedBy && (
                    <div className="mt-2.5 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5 flex items-center justify-between">
                      <span>
                        Claimed by <strong>{batch.claimedBy}</strong>
                      </span>
                      {batch.claimedAt && (
                        <span className="text-emerald-700/80">
                          {new Date(batch.claimedAt).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      )}
                    </div>
                  )}

                  <div className="mt-4">
                    {isExpired ? (
                      <div className="w-full py-2 px-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-sm font-medium flex items-center justify-center gap-1.5">
                        <AlertTriangle className="w-4 h-4" /> Window Closed (Expired)
                      </div>
                    ) : batch.status === 'AVAILABLE' ? (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleClaim(batch.id);
                        }}
                        className="w-full py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-medium transition cursor-pointer"
                      >
                        Claim Pickup Batch
                      </button>
                    ) : (
                      <div className="flex items-center gap-2">
                        <div className="flex-1 py-2 px-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-medium flex items-center justify-center gap-1.5">
                          <CheckCircle2 className="w-4 h-4" /> Locked
                        </div>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRelease(batch.id);
                          }}
                          className="py-2 px-3 rounded-lg border border-slate-300 hover:bg-slate-100 text-slate-700 text-sm font-medium transition cursor-pointer"
                        >
                          Release Claim
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </section>

        <section className="lg:col-span-7 xl:col-span-8 h-[450px] lg:h-[calc(100vh-72px)] relative">
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-[400] bg-white/95 backdrop-blur border border-slate-200 shadow-md rounded-full px-4 py-2 text-xs sm:text-sm flex items-center gap-3">
            <Route className="w-4 h-4 text-emerald-700 shrink-0" />
            {claimedBatches.length < 2 ? (
              <span className="text-slate-600">
                Claim at least <strong>2 batches</strong> to calculate an OSRM pickup route
              </span>
            ) : routeLoading ? (
              <span className="text-slate-600">Calculating OSRM route…</span>
            ) : routeStats ? (
              <span className="text-slate-900 font-medium">
                {routeStats.stops} stops • <strong>{routeStats.distanceKm} km</strong> •{' '}
                <strong>~{routeStats.etaMins} min</strong> driving ETA
              </span>
            ) : (
              <span className="text-amber-700">Route unavailable right now</span>
            )}
          </div>

          <MapContainer
            center={[13.037, 80.17]}
            zoom={14}
            scrollWheelZoom={true}
            className="h-full w-full"
          >
            <TileLayer
              attribution='&copy; OpenStreetMap contributors'
              url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            />
            {routeCoords.length > 1 && (
              <Polyline
                positions={routeCoords}
                pathOptions={{ color: '#047857', weight: 5, opacity: 0.85 }}
              />
            )}
            {filteredBatches.map((batch) => (
              <Marker key={batch.id} position={[batch.lat, batch.lng]}>
                <Popup>
                  <div className="text-sm">
                    <p className="font-semibold text-slate-900">{batch.item}</p>
                    <p className="text-slate-600">{batch.donor}</p>
                    <p className="mt-1 text-xs font-medium text-emerald-700">
                      {batch.portions} portions • {batch.status}
                      {batch.claimedBy ? ` (${batch.claimedBy})` : ''}
                    </p>
                  </div>
                </Popup>
              </Marker>
            ))}
          </MapContainer>
        </section>
      </main>

      {isModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold text-slate-900">Post Surplus Food Batch</h2>
              <button
                onClick={() => setIsModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAddBatch} className="space-y-3.5 text-sm">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Donor Name</label>
                <input
                  type="text"
                  required
                  placeholder="e.g., Annapoorna Bakery"
                  value={formData.donor}
                  onChange={(e) => setFormData({ ...formData, donor: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">Food Description</label>
                <input
                  type="text"
                  required
                  placeholder="e.g., 15 boxes of veg biryani"
                  value={formData.item}
                  onChange={(e) => setFormData({ ...formData, item: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Portions</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={formData.portions}
                    onChange={(e) => setFormData({ ...formData, portions: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Dietary Tag</label>
                  <select
                    value={formData.dietary}
                    onChange={(e) => setFormData({ ...formData, dietary: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-white"
                  >
                    <option value="Veg">Veg</option>
                    <option value="Non-Veg">Non-Veg</option>
                    <option value="Mixed">Mixed</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Valid For (mins)</label>
                  <input
                    type="number"
                    min="1"
                    max="480"
                    required
                    value={formData.minsLeft}
                    onChange={(e) => setFormData({ ...formData, minsLeft: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Area / Address</label>
                  <input
                    type="text"
                    placeholder="e.g., Porur Junction"
                    value={formData.address}
                    onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              <button
                type="submit"
                className="w-full mt-2 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-lg transition cursor-pointer"
              >
                Publish Batch to Map
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
