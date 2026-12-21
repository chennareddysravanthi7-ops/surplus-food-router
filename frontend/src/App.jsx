import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  MapContainer,
  TileLayer,
  Marker,
  Popup,
  Polyline,
  useMap,
  useMapEvents,
} from 'react-leaflet';
import {
  Clock,
  MapPin,
  Package,
  CheckCircle2,
  Utensils,
  Plus,
  X,
  Route,
  UserCheck,
  Search,
  ArrowDown,
  ShieldCheck,
  Sparkles,
  ExternalLink,
  Copy,
  Check,
  Navigation,
  Leaf,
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
const DEFAULT_CENTER = [13.037, 80.17];

function formatCountdown(expiresAt, nowMs = Date.now()) {
  if (!expiresAt) return '00:00';
  const diffSec = Math.max(0, Math.floor((new Date(expiresAt).getTime() - nowMs) / 1000));
  const hours = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;

  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

async function geocodeAddress(query) {
  const trimmed = query.trim();
  if (!trimmed) return null;

  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(
    trimmed
  )}`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`Geocoder HTTP ${res.status}`);
  const results = await res.json();
  if (!Array.isArray(results) || results.length === 0) return null;

  return {
    lat: Number(results[0].lat),
    lng: Number(results[0].lon),
    displayName: results[0].display_name,
  };
}

async function reverseGeocode(lat, lng) {
  const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${encodeURIComponent(
    lat
  )}&lon=${encodeURIComponent(lng)}`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) return null;
  const data = await res.json();
  return data?.display_name || null;
}

function buildGoogleMapsUrl(stops) {
  if (!stops || stops.length < 2) return '#';
  const origin = `${stops[0].lat},${stops[0].lng}`;
  const destination = `${stops[stops.length - 1].lat},${stops[stops.length - 1].lng}`;
  const middle = stops.slice(1, -1).map((s) => `${s.lat},${s.lng}`);
  const params = new URLSearchParams({
    api: '1',
    origin,
    destination,
    travelmode: 'driving',
  });
  if (middle.length > 0) {
    params.set('waypoints', middle.join('|'));
  }
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

function MapViewportSync({ selectedId, center, routeKey, routeCoords }) {
  const map = useMap();
  const lastAppliedRef = useRef('');

  useEffect(() => {
    const signature =
      routeCoords.length > 1 ? `route:${routeKey}` : `pin:${selectedId ?? 'default'}`;
    if (lastAppliedRef.current === signature) return;
    lastAppliedRef.current = signature;

    if (routeCoords.length > 1) {
      map.fitBounds(routeCoords, { padding: [50, 50], maxZoom: 14 });
      return;
    }
    if (Array.isArray(center) && center.length === 2) {
      map.setView(center, 13, { animate: false });
    }
  }, [selectedId, center, routeKey, routeCoords, map]);

  return null;
}

function PickerClickHandler({ onPick }) {
  useMapEvents({
    click(e) {
      onPick({ lat: e.latlng.lat, lng: e.latlng.lng });
    },
  });
  return null;
}

function PickerCenterSync({ center }) {
  const map = useMap();
  const lastCenterRef = useRef('');

  useEffect(() => {
    if (!Array.isArray(center) || center.length !== 2) return;
    const key = `${center[0].toFixed(5)},${center[1].toFixed(5)}`;
    if (lastCenterRef.current === key) return;
    lastCenterRef.current = key;
    map.setView(center, map.getZoom() || 13, { animate: false });
  }, [center, map]);

  return null;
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
  const [geocoding, setGeocoding] = useState(false);
  const [geoStatus, setGeoStatus] = useState('');
  const [resolvedCoords, setResolvedCoords] = useState(null);
  const [pickerCenter, setPickerCenter] = useState(DEFAULT_CENTER);
  const [copiedPlan, setCopiedPlan] = useState(false);
  const expirySyncInFlight = useRef(false);
  const syncedExpiredIdsRef = useRef(new Set());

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
    setSelectedId((prev) => {
      if (prev && data.some((b) => b.id === prev)) return prev;
      return data.length > 0 ? data[0].id : null;
    });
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
    const newlyOverdue = batches.filter(
      (b) =>
        b.status === 'AVAILABLE' &&
        b.expiresAt &&
        new Date(b.expiresAt).getTime() <= nowTick &&
        !syncedExpiredIdsRef.current.has(b.id)
    );
    if (newlyOverdue.length === 0) return;

    newlyOverdue.forEach((b) => syncedExpiredIdsRef.current.add(b.id));
    setBatches((prev) =>
      prev.filter(
        (b) =>
          b.status === 'CLAIMED' ||
          (b.expiresAt && new Date(b.expiresAt).getTime() > nowTick)
      )
    );
    syncExpiredBatches();
  }, [batches, nowTick, syncExpiredBatches]);

  const activeBatches = useMemo(
    () =>
      batches.filter(
        (b) =>
          b.status === 'CLAIMED' ||
          (b.expiresAt && new Date(b.expiresAt).getTime() > nowTick)
      ),
    [batches, nowTick]
  );

  const claimedBatches = useMemo(
    () => activeBatches.filter((b) => b.status === 'CLAIMED'),
    [activeBatches]
  );

  const availableBatches = useMemo(
    () => activeBatches.filter((b) => b.status === 'AVAILABLE'),
    [activeBatches]
  );

  const availableCount = availableBatches.length;

  const totalAvailablePortions = useMemo(
    () => availableBatches.reduce((sum, b) => sum + (Number(b.portions) || 0), 0),
    [availableBatches]
  );

  const claimedPortions = useMemo(
    () => claimedBatches.reduce((sum, b) => sum + (Number(b.portions) || 0), 0),
    [claimedBatches]
  );

  const savedKg = (claimedPortions * 0.45).toFixed(1);
  const co2AvoidedKg = (Number(savedKg) * 2.5).toFixed(1);

  const visibleBatches = useMemo(() => {
    return activeBatches.filter((b) => {
      const matchesDietary = dietaryFilter === 'ALL' || b.dietary === dietaryFilter;
      const matchesStatus = statusFilter === 'ALL' || b.status === statusFilter;
      return matchesDietary && matchesStatus;
    });
  }, [activeBatches, dietaryFilter, statusFilter]);

  const selectedBatch = useMemo(
    () => visibleBatches.find((b) => b.id === selectedId) || null,
    [visibleBatches, selectedId]
  );

  const mapCenter = useMemo(() => {
    if (selectedBatch) return [selectedBatch.lat, selectedBatch.lng];
    if (visibleBatches.length > 0) return [visibleBatches[0].lat, visibleBatches[0].lng];
    return DEFAULT_CENTER;
  }, [selectedBatch, visibleBatches]);

  const claimedRouteKey = useMemo(
    () =>
      claimedBatches
        .map((b) => `${b.id}:${b.lng.toFixed(5)},${b.lat.toFixed(5)}`)
        .join(';'),
    [claimedBatches]
  );

  const googleMapsUrl = useMemo(
    () => buildGoogleMapsUrl(claimedBatches),
    [claimedBatches]
  );

  useEffect(() => {
    if (claimedBatches.length < 2) {
      setRouteCoords([]);
      setRouteStats(null);
      setRouteLoading(false);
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
        }
      })
      .finally(() => setRouteLoading(false));

    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [claimedRouteKey]);

  const handleCopyPickupPlan = async () => {
    if (claimedBatches.length === 0) return;
    const header = `Surplus Food Router — Pickup Plan${
      volunteerName.trim() ? ` (${volunteerName.trim()})` : ''
    }`;
    const summary = routeStats
      ? `Total: ${routeStats.stops} stops • ${routeStats.distanceKm} km • ~${routeStats.etaMins} min ETA`
      : `Total: ${claimedBatches.length} stop(s)`;
    const lines = claimedBatches.map(
      (b, idx) =>
        `${idx + 1}. ${b.item} (${b.portions} portions, ${b.dietary}) — ${b.donor} | ${b.address}`
    );
    const navLine = claimedBatches.length >= 2 ? `\nGoogle Maps: ${googleMapsUrl}` : '';
    const text = [header, summary, '', ...lines].join('\n') + navLine;

    try {
      await navigator.clipboard.writeText(text);
      setCopiedPlan(true);
      setTimeout(() => setCopiedPlan(false), 2000);
    } catch (err) {
      console.error('Clipboard copy failed:', err);
      alert('Could not copy automatically. Copy failed in this browser context.');
    }
  };

  const handlePickOnMap = async (coords) => {
    setResolvedCoords(coords);
    setPickerCenter([coords.lat, coords.lng]);
    setGeoStatus(`Pinned at ${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`);

    try {
      const label = await reverseGeocode(coords.lat, coords.lng);
      if (label) {
        setFormData((prev) => ({
          ...prev,
          address: prev.address.trim()
            ? prev.address
            : label.split(',').slice(0, 3).join(',').trim(),
        }));
        setGeoStatus(`Pinned: ${label}`);
      }
    } catch (err) {
      console.error('Reverse geocode error:', err);
    }
  };

  const handleLookupAddress = async () => {
    const query = formData.address.trim();
    if (!query) {
      setGeoStatus(
        'Type a city or street first (e.g., Gachibowli, Hyderabad), or click the map.'
      );
      return;
    }
    setGeocoding(true);
    setGeoStatus('');
    try {
      const hit = await geocodeAddress(query);
      if (!hit) {
        setResolvedCoords(null);
        setGeoStatus(
          'Location not found. Try adding the city/state or click directly on the map.'
        );
        return;
      }
      setResolvedCoords({ lat: hit.lat, lng: hit.lng });
      setPickerCenter([hit.lat, hit.lng]);
      setGeoStatus(`Pinned: ${hit.displayName}`);
    } catch (err) {
      console.error('Geocoding error:', err);
      setGeoStatus('Could not reach OpenStreetMap geocoder right now.');
    } finally {
      setGeocoding(false);
    }
  };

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
      if (res.status === 410) {
        setBatches((prev) => prev.filter((b) => b.id !== id));
        return;
      }
      if (!res.ok) {
        const text = await res.text();
        alert(`Release failed (${res.status}): ${text}`);
        await loadBatches();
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

    const addressQuery = formData.address.trim();
    let coords = resolvedCoords;

    if (!coords && addressQuery) {
      setGeocoding(true);
      try {
        const hit = await geocodeAddress(addressQuery);
        if (hit) {
          coords = { lat: hit.lat, lng: hit.lng };
        }
      } catch (err) {
        console.error('Submit geocoding error:', err);
      } finally {
        setGeocoding(false);
      }
    }

    if (!coords) {
      alert(
        'Click the map to drop a pickup pin, or click the search icon with a fuller address.'
      );
      return;
    }

    const payload = {
      donor: formData.donor.trim(),
      item: formData.item.trim(),
      portions: Number(formData.portions),
      dietary: formData.dietary,
      minsLeft: Number(formData.minsLeft),
      address: addressQuery || `${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}`,
      lat: coords.lat,
      lng: coords.lng,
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
      setResolvedCoords(null);
      setGeoStatus('');
      setIsModalOpen(false);
    } catch (err) {
      console.error('Failed to add batch:', err);
      alert('Network error publishing batch. Is uvicorn running?');
    }
  };

  const openModal = () => {
    setResolvedCoords(null);
    setGeoStatus('');
    setPickerCenter(mapCenter);
    setIsModalOpen(true);
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#FAF9F6] text-slate-900">
      {/* Sticky Glass Navigation Bar */}
      <header className="sticky top-0 z-40 bg-white/85 backdrop-blur-md border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-4">
          <a href="#top" className="flex items-center gap-2.5 group">
            <div className="w-9 h-9 rounded-xl bg-emerald-900 text-amber-300 flex items-center justify-center shadow-sm">
              <Utensils className="w-4 h-4" />
            </div>
            <div className="leading-tight">
              <span className="font-bold text-slate-900 tracking-tight text-base">
                Surplus Food Router
              </span>
              <span className="hidden sm:block text-[11px] text-slate-500 font-medium">
                Live Community Rescue Network
              </span>
            </div>
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600">
            <a href="#live-board" className="hover:text-emerald-900 transition">
              Live Board
            </a>
            <a href="#how-it-works" className="hover:text-emerald-900 transition">
              How It Works
            </a>
            <a
              href="https://github.com/chennareddysravanthi7-ops/surplus-food-router"
              target="_blank"
              rel="noreferrer"
              className="hover:text-emerald-900 transition flex items-center gap-1.5"
            >
              <ExternalLink className="w-4 h-4" /> GitHub
            </a>
          </nav>

          <div className="flex items-center gap-3">
            <span className="hidden sm:inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200/70 px-3 py-1.5 rounded-full">
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              Live API
            </span>
            <button
              onClick={openModal}
              className="inline-flex items-center gap-1.5 bg-emerald-900 hover:bg-emerald-800 text-white text-sm font-semibold px-4 py-2 rounded-xl shadow-sm transition cursor-pointer"
            >
              <Plus className="w-4 h-4 text-amber-300" /> Post Batch
            </button>
          </div>
        </div>
      </header>

      {errorMsg && (
        <div className="bg-red-600 text-white text-sm px-6 py-2.5 font-medium text-center">
          {errorMsg}
        </div>
      )}

      {/* Editorial Hero Section */}
      <section id="top" className="relative overflow-hidden border-b border-slate-200/80 bg-[#FAF9F6]">
        <div className="max-w-7xl mx-auto px-5 sm:px-8 pt-12 pb-14 lg:pt-16 lg:pb-16">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
            <div className="lg:col-span-7 space-y-6">
              <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-900 bg-amber-100/80 border border-amber-200 px-3 py-1 rounded-full">
                <Sparkles className="w-3.5 h-3.5 text-amber-600" />
                Zero-Waste Civic Tech • Open Source
              </div>

              <h1 className="text-4xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-slate-950 leading-[1.08]">
                Rescue surplus meals before the clock runs out.
              </h1>

              <p className="text-base sm:text-lg text-slate-600 max-w-2xl leading-relaxed">
                Connecting local bakeries, hostels, and event halls with volunteers in real time.
                Every unclaimed batch auto-expires on schedule, and multiple claimed pickups
                generate an instant OSRM driving route.
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <a
                  href="#live-board"
                  className="inline-flex items-center gap-2 bg-emerald-900 hover:bg-emerald-800 text-white font-semibold px-6 py-3 rounded-xl shadow-sm transition"
                >
                  Browse Live Batches
                  <ArrowDown className="w-4 h-4 text-amber-300" />
                </a>
                <button
                  onClick={openModal}
                  className="inline-flex items-center gap-2 bg-white hover:bg-slate-50 text-slate-900 border border-slate-300 font-semibold px-6 py-3 rounded-xl shadow-sm transition cursor-pointer"
                >
                  Post Surplus Food
                </button>
              </div>
            </div>

            {/* Live Impact & CO2 Strip */}
            <div className="lg:col-span-5 grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-1 gap-4">
              <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm flex items-center justify-between">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Active Available
                  </p>
                  <p className="mt-1 text-3xl font-bold text-slate-950 tabular-nums">
                    {availableCount}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {totalAvailablePortions} fresh portions open
                  </p>
                </div>
                <div className="w-11 h-11 rounded-xl bg-sky-50 text-sky-700 flex items-center justify-center">
                  <MapPin className="w-5 h-5" />
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm flex items-center justify-between">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Rescued So Far
                  </p>
                  <p className="mt-1 text-3xl font-bold text-emerald-900 tabular-nums">
                    {claimedPortions} <span className="text-base font-medium text-slate-500">meals</span>
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    ~{savedKg} kg food saved across {claimedBatches.length} stop(s)
                  </p>
                </div>
                <div className="w-11 h-11 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center">
                  <Package className="w-5 h-5" />
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm flex items-center justify-between">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Est. CO₂ Avoided
                  </p>
                  <p className="mt-1 text-3xl font-bold text-amber-600 tabular-nums">
                    {co2AvoidedKg} <span className="text-base font-medium text-slate-500">kg</span>
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5">Based on claimed rescue volume</p>
                </div>
                <div className="w-11 h-11 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
                  <Leaf className="w-5 h-5" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Live Rescue Board */}
      <section id="live-board" className="max-w-7xl w-full mx-auto px-4 sm:px-8 py-10">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6">
          <div>
            <h2 className="text-2xl font-bold tracking-tight text-slate-950">
              Live Rescue Board
            </h2>
            <p className="text-sm text-slate-600 mt-1">
              Claim batches below to lock them, copy a WhatsApp pickup plan, or launch Google Maps.
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs font-medium text-slate-600">
            <span className="inline-flex items-center gap-1.5 bg-white border border-slate-200 px-3 py-1.5 rounded-full">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" /> Auto-expires unclaimed batches
            </span>
          </div>
        </div>

        <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden grid grid-cols-1 lg:grid-cols-12">
          {/* Sidebar List */}
          <aside className="lg:col-span-5 xl:col-span-4 p-5 overflow-y-auto max-h-[680px] space-y-3 border-b lg:border-b-0 lg:border-r border-slate-200 bg-slate-50/40">
            <div className="p-3.5 rounded-2xl bg-white border border-slate-200 space-y-3 shadow-2xs">
              <div className="flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-emerald-800 shrink-0" />
                <input
                  type="text"
                  placeholder="Volunteer / NGO name for claims..."
                  value={volunteerName}
                  onChange={(e) => setVolunteerName(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600 focus:bg-white"
                />
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                {['ALL', 'Veg', 'Non-Veg', 'Mixed'].map((diet) => (
                  <button
                    key={diet}
                    onClick={() => setDietaryFilter(diet)}
                    className={`px-3 py-1 rounded-full font-medium transition cursor-pointer ${
                      dietaryFilter === diet
                        ? 'bg-emerald-900 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {diet === 'ALL' ? 'All Diet' : diet}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                {['ALL', 'AVAILABLE', 'CLAIMED'].map((status) => (
                  <button
                    key={status}
                    onClick={() => setStatusFilter(status)}
                    className={`px-3 py-1 rounded-full font-medium transition cursor-pointer ${
                      statusFilter === status
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {status === 'ALL' ? 'All Status' : status}
                  </button>
                ))}
              </div>
            </div>

            {visibleBatches.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500 border border-dashed border-slate-300 rounded-2xl bg-white">
                No active batches match your filters right now.
                <button
                  onClick={openModal}
                  className="block mx-auto mt-3 text-emerald-800 font-semibold hover:underline cursor-pointer"
                >
                  + Post the first batch
                </button>
              </div>
            ) : (
              visibleBatches.map((batch) => {
                const remainingMs = batch.expiresAt
                  ? Math.max(0, new Date(batch.expiresAt).getTime() - nowTick)
                  : 0;
                const isUrgent = batch.status === 'AVAILABLE' && remainingMs <= 30 * 60 * 1000;
                const isLarge = Number(batch.portions) >= 40;
                const isSelected = batch.id === selectedId;
                const accentBorder =
                  batch.status === 'CLAIMED'
                    ? 'border-l-emerald-600'
                    : isUrgent
                    ? 'border-l-amber-500'
                    : 'border-l-sky-500';

                return (
                  <div
                    key={batch.id}
                    onClick={() => setSelectedId(batch.id)}
                    className={`p-4 rounded-2xl border border-l-4 transition cursor-pointer bg-white ${accentBorder} ${
                      isSelected
                        ? 'border-emerald-400 ring-2 ring-emerald-100 shadow-sm'
                        : 'border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="font-semibold text-slate-950">{batch.item}</h3>
                        <p className="text-sm text-slate-600">{batch.donor}</p>
                      </div>
                      <span
                        className={`text-xs font-semibold px-2.5 py-1 rounded-full whitespace-nowrap tabular-nums ${
                          batch.status === 'CLAIMED'
                            ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                            : isUrgent
                            ? 'bg-amber-50 text-amber-800 border border-amber-200'
                            : 'bg-sky-50 text-sky-800 border border-sky-200'
                        }`}
                      >
                        {batch.status === 'CLAIMED'
                          ? 'Claimed'
                          : formatCountdown(batch.expiresAt, nowTick)}
                      </span>
                    </div>

                    {(isUrgent || isLarge) && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {isUrgent && (
                          <span className="text-[11px] font-semibold bg-amber-100 text-amber-800 px-2 py-0.5 rounded-full">
                            Urgent Rescue
                          </span>
                        )}
                        {isLarge && (
                          <span className="text-[11px] font-semibold bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full">
                            Large Donation
                          </span>
                        )}
                      </div>
                    )}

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
                      <div className="mt-2.5 text-xs text-emerald-900 bg-emerald-50/80 border border-emerald-200/80 rounded-xl px-3 py-1.5 flex items-center justify-between">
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

                    <div className="mt-3.5">
                      {batch.status === 'AVAILABLE' ? (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleClaim(batch.id);
                          }}
                          className="w-full py-2 px-3 rounded-xl bg-emerald-900 hover:bg-emerald-800 text-white text-sm font-medium transition cursor-pointer"
                        >
                          Claim Pickup Batch
                        </button>
                      ) : (
                        <div className="flex items-center gap-2">
                          <div className="flex-1 py-2 px-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-medium flex items-center justify-center gap-1.5">
                            <CheckCircle2 className="w-4 h-4" /> Locked
                          </div>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleRelease(batch.id);
                            }}
                            className="py-2 px-3 rounded-xl border border-slate-300 hover:bg-slate-100 text-slate-700 text-sm font-medium transition cursor-pointer"
                          >
                            Release
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </aside>

          {/* Interactive Map */}
          <div className="lg:col-span-7 xl:col-span-8 h-[480px] lg:h-[680px] relative">
            <div className="absolute top-4 left-1/2 -translate-x-1/2 z-[400] bg-white/95 backdrop-blur-md border border-slate-200 shadow-md rounded-2xl sm:rounded-full px-4 py-2 text-xs sm:text-sm flex flex-wrap items-center justify-center gap-2.5 max-w-[94%]">
              <Route className="w-4 h-4 text-emerald-800 shrink-0" />
              {claimedBatches.length < 2 ? (
                <span className="text-slate-600">
                  Claim at least <strong>2 batches</strong> to calculate an OSRM route
                </span>
              ) : routeStats ? (
                <>
                  <span className="text-slate-900 font-medium">
                    {routeStats.stops} stops • <strong>{routeStats.distanceKm} km</strong> •{' '}
                    <strong>~{routeStats.etaMins} min</strong> ETA
                    {routeLoading ? ' (updating…)' : ''}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleCopyPickupPlan}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold transition cursor-pointer"
                      title="Copy WhatsApp-ready pickup plan"
                    >
                      {copiedPlan ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-700" /> Copied
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" /> Copy Plan
                        </>
                      )}
                    </button>
                    <a
                      href={googleMapsUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-900 hover:bg-emerald-800 text-white text-xs font-semibold transition"
                    >
                      <Navigation className="w-3.5 h-3.5 text-amber-300" /> Google Maps
                    </a>
                  </div>
                </>
              ) : (
                <span className="text-slate-600">Calculating OSRM route…</span>
              )}
            </div>

            <MapContainer
              center={DEFAULT_CENTER}
              zoom={13}
              scrollWheelZoom={true}
              className="h-full w-full"
            >
              <TileLayer
                attribution='&copy; OpenStreetMap contributors'
                url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              />
              <MapViewportSync
                selectedId={selectedId}
                center={mapCenter}
                routeKey={claimedRouteKey}
                routeCoords={routeCoords}
              />
              {routeCoords.length > 1 && (
                <Polyline
                  positions={routeCoords}
                  pathOptions={{ color: '#065F46', weight: 5, opacity: 0.9 }}
                />
              )}
              {visibleBatches.map((batch) => (
                <Marker
                  key={batch.id}
                  position={[batch.lat, batch.lng]}
                  eventHandlers={{ click: () => setSelectedId(batch.id) }}
                >
                  <Popup>
                    <div className="text-sm">
                      <p className="font-semibold text-slate-900">{batch.item}</p>
                      <p className="text-slate-600">{batch.donor}</p>
                      <p className="text-xs text-slate-500">{batch.address}</p>
                      <p className="mt-1 text-xs font-medium text-emerald-700">
                        {batch.portions} portions • {batch.status}
                        {batch.claimedBy ? ` (${batch.claimedBy})` : ''}
                      </p>
                    </div>
                  </Popup>
                </Marker>
              ))}
            </MapContainer>
          </div>
        </div>
      </section>

      {/* How It Works */}
      <section id="how-it-works" className="max-w-7xl w-full mx-auto px-5 sm:px-8 pb-16 pt-4">
        <div className="text-center max-w-xl mx-auto mb-10">
          <h2 className="text-2xl font-bold tracking-tight text-slate-950">How It Works</h2>
          <p className="text-sm text-slate-600 mt-1.5">
            Three simple steps to move surplus food safely before expiry.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {[
            {
              step: '01',
              title: 'Donors Post Surplus',
              desc: 'Bakeries, hostels, or halls enter portions, dietary tags, pickup window, and pinpoint the exact address on the map.',
            },
            {
              step: '02',
              title: 'Volunteers Claim & Lock',
              desc: 'Verified volunteers claim available batches under their name, locking them so no two teams head to the same pickup.',
            },
            {
              step: '03',
              title: 'Auto-Routed Pickup',
              desc: 'Claim two or more stops to draw the driving route, copy a WhatsApp dispatch list, or open navigation in Google Maps.',
            },
          ].map((item) => (
            <div
              key={item.step}
              className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs"
            >
              <span className="inline-block text-xs font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-full mb-4">
                Step {item.step}
              </span>
              <h3 className="text-lg font-semibold text-slate-950">{item.title}</h3>
              <p className="text-sm text-slate-600 mt-2 leading-relaxed">{item.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Footer */}
      <footer className="mt-auto border-t border-slate-200 bg-white">
        <div className="max-w-7xl mx-auto px-5 sm:px-8 py-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500">
          <div className="flex items-center gap-2 font-medium text-slate-700">
            <Utensils className="w-4 h-4 text-emerald-800" />
            <span>Surplus Food Router</span>
          </div>
          <p>Built with FastAPI • React • Leaflet • OpenStreetMap • OSRM</p>
          <a
            href="https://github.com/chennareddysravanthi7-ops/surplus-food-router"
            target="_blank"
            rel="noreferrer"
            className="hover:text-emerald-900 font-medium transition"
          >
            Source on GitHub →
          </a>
        </div>
      </footer>

      {/* Post Batch Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-2xl max-w-lg w-full p-6 max-h-[92vh] overflow-y-auto border border-slate-200">
            <div className="flex items-center justify-between mb-5">
              <div>
                <h2 className="text-lg font-bold text-slate-950">Post Surplus Food Batch</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Search an address or click the mini-map to drop your pickup pin.
                </p>
              </div>
              <button
                onClick={() => setIsModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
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
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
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
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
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
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Dietary Tag</label>
                  <select
                    value={formData.dietary}
                    onChange={(e) => setFormData({ ...formData, dietary: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600 bg-white"
                  >
                    <option value="Veg">Veg</option>
                    <option value="Non-Veg">Non-Veg</option>
                    <option value="Mixed">Mixed</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Valid For (mins)</label>
                  <input
                    type="number"
                    min="1"
                    max="480"
                    required
                    value={formData.minsLeft}
                    onChange={(e) => setFormData({ ...formData, minsLeft: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Area / Address</label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      required
                      placeholder="e.g., Gachibowli, Hyderabad"
                      value={formData.address}
                      onChange={(e) => {
                        setResolvedCoords(null);
                        setGeoStatus('');
                        setFormData({ ...formData, address: e.target.value });
                      }}
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                    <button
                      type="button"
                      onClick={handleLookupAddress}
                      disabled={geocoding}
                      className="px-2.5 py-2 border border-slate-300 rounded-xl hover:bg-slate-100 text-slate-700 shrink-0 cursor-pointer disabled:opacity-60"
                      title="Find coordinates on map"
                    >
                      <Search className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs text-slate-600">
                  <span className="font-medium">Click map to drop pickup pin</span>
                  {resolvedCoords && (
                    <span className="tabular-nums text-emerald-800 font-medium">
                      {resolvedCoords.lat.toFixed(4)}, {resolvedCoords.lng.toFixed(4)}
                    </span>
                  )}
                </div>
                <div className="h-48 w-full rounded-2xl overflow-hidden border border-slate-300">
                  <MapContainer
                    center={pickerCenter}
                    zoom={12}
                    scrollWheelZoom={true}
                    className="h-full w-full"
                  >
                    <TileLayer
                      attribution='&copy; OpenStreetMap contributors'
                      url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                    />
                    <PickerCenterSync center={pickerCenter} />
                    <PickerClickHandler onPick={handlePickOnMap} />
                    {resolvedCoords && (
                      <Marker position={[resolvedCoords.lat, resolvedCoords.lng]} />
                    )}
                  </MapContainer>
                </div>
              </div>

              {geoStatus && (
                <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
                  {geocoding ? 'Searching map coordinates…' : geoStatus}
                </p>
              )}

              <button
                type="submit"
                disabled={geocoding}
                className="w-full mt-2 py-2.5 bg-emerald-900 hover:bg-emerald-800 text-white font-semibold rounded-xl transition cursor-pointer disabled:opacity-60"
              >
                {geocoding ? 'Locating Address…' : 'Publish Batch to Map'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
