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
  Route,
  UserCheck,
  Search,
  ArrowRight,
  ShieldCheck,
  Sparkles,
  Copy,
  Check,
  Navigation,
  Leaf,
  LogIn,
  LogOut,
  AlertCircle,
  Store,
  Truck,
  PackageCheck,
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
const AUTH_API_URL = 'http://127.0.0.1:8000/api/auth';
const VOLUNTEER_STORAGE_KEY = 'surplus_router_volunteer_name';
const AUTH_STORAGE_KEY = 'surplus_router_user_session';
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
  const [userSession, setUserSession] = useState(() => {
    try {
      const raw = localStorage.getItem(AUTH_STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });

  const [activePage, setActivePage] = useState(() => {
    if (userSession?.role === 'Donor') return 'donor';
    if (userSession?.role === 'Volunteer') return 'volunteer';
    return 'home';
  });

  // 'login' | 'signup'
  const [authMode, setAuthMode] = useState('login');
  // 'Donor' | 'Volunteer'
  const [portalRole, setPortalRole] = useState(() =>
    userSession?.role === 'Donor' ? 'Donor' : 'Volunteer'
  );
  const [authError, setAuthError] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const [loginForm, setLoginForm] = useState({
    name: userSession?.name || '',
    email: userSession?.email || '',
    password: '',
  });

  const [batches, setBatches] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [statusNotice, setStatusNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [routeCoords, setRouteCoords] = useState([]);
  const [routeStats, setRouteStats] = useState(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [dietaryFilter, setDietaryFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [volunteerName, setVolunteerName] = useState(
    () =>
      (userSession?.role === 'Volunteer' ? userSession.name : '') ||
      localStorage.getItem(VOLUNTEER_STORAGE_KEY) ||
      ''
  );

  // Donor form & pin picker state
  const [geocoding, setGeocoding] = useState(false);
  const [geoStatus, setGeoStatus] = useState('');
  const [resolvedCoords, setResolvedCoords] = useState(null);
  const [pickerCenter, setPickerCenter] = useState(DEFAULT_CENTER);
  const [submittingBatch, setSubmittingBatch] = useState(false);
  const [deliveringId, setDeliveringId] = useState(null);
  const [copiedPlan, setCopiedPlan] = useState(false);

  const expirySyncInFlight = useRef(false);
  const syncedExpiredIdsRef = useRef(new Set());

  const [formData, setFormData] = useState({
    donor: userSession?.role === 'Donor' ? userSession.name : '',
    item: '',
    portions: 20,
    dietary: 'Veg',
    minsLeft: 60,
    address: '',
  });

  const isDonorAuthenticated = userSession?.role === 'Donor';
  const isVolunteerAuthenticated = userSession?.role === 'Volunteer';

  const openPortalLogin = useCallback((role) => {
    setPortalRole(role);
    setAuthMode('login');
    setAuthError('');
    setActivePage('login');
  }, []);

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
    if (!userSession?.accessToken) return;
    let cancelled = false;

    fetch(`${AUTH_API_URL}/me`, {
      headers: { Authorization: `Bearer ${userSession.accessToken}` },
    })
      .then(async (res) => {
        if (!res.ok) {
          if (res.status === 401 && !cancelled) {
            setUserSession(null);
            localStorage.removeItem(AUTH_STORAGE_KEY);
            setActivePage('login');
          }
          return null;
        }
        return res.json();
      })
      .then((me) => {
        if (!me || cancelled) return;
        const refreshed = { ...userSession, ...me };
        setUserSession(refreshed);
        localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(refreshed));
        setPortalRole(me.role === 'Donor' ? 'Donor' : 'Volunteer');
        if (me.role === 'Volunteer') {
          setVolunteerName((prev) => prev || me.name);
        } else if (me.role === 'Donor') {
          setFormData((prev) => ({ ...prev, donor: prev.donor || me.name }));
        }
      })
      .catch((err) => {
        console.error('Session verification failed:', err);
      });

    return () => {
      cancelled = true;
    };
  }, [userSession?.accessToken]);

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
          b.status === 'DELIVERED' ||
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
          b.status === 'DELIVERED' ||
          (b.expiresAt && new Date(b.expiresAt).getTime() > nowTick)
      ),
    [batches, nowTick]
  );

  const claimedBatches = useMemo(
    () => activeBatches.filter((b) => b.status === 'CLAIMED'),
    [activeBatches]
  );

  const deliveredBatches = useMemo(
    () => activeBatches.filter((b) => b.status === 'DELIVERED'),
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

  const rescuedBatches = useMemo(
    () => activeBatches.filter((b) => b.status === 'CLAIMED' || b.status === 'DELIVERED'),
    [activeBatches]
  );

  const rescuedPortions = useMemo(
    () => rescuedBatches.reduce((sum, b) => sum + (Number(b.portions) || 0), 0),
    [rescuedBatches]
  );

  const savedKg = (rescuedPortions * 0.45).toFixed(1);
  const co2AvoidedKg = (Number(savedKg) * 2.5).toFixed(1);

  const donorBatches = useMemo(() => {
    const activeDonor = (formData.donor || (isDonorAuthenticated ? userSession.name : ''))
      .trim()
      .toLowerCase();
    if (!activeDonor) return activeBatches;
    const mine = activeBatches.filter(
      (b) => (b.donor || '').trim().toLowerCase() === activeDonor
    );
    return mine.length > 0 ? mine : activeBatches;
  }, [activeBatches, formData.donor, isDonorAuthenticated, userSession]);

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

  const googleMapsUrl = useMemo(() => buildGoogleMapsUrl(claimedBatches), [claimedBatches]);

  useEffect(() => {
    if (!isVolunteerAuthenticated || claimedBatches.length < 2) {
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
  }, [isVolunteerAuthenticated, claimedRouteKey]);

  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    setAuthError('');
    setAuthSubmitting(true);

    const endpoint = authMode === 'signup' ? `${AUTH_API_URL}/signup` : `${AUTH_API_URL}/login`;
    const body =
      authMode === 'signup'
        ? {
            name: loginForm.name.trim(),
            email: loginForm.email.trim(),
            password: loginForm.password,
            role: portalRole,
          }
        : {
            email: loginForm.email.trim(),
            password: loginForm.password,
          };

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.detail || `Authentication failed (${res.status})`);
        return;
      }

      if (authMode === 'login' && data.user?.role !== portalRole) {
        setAuthError(
          `This account is registered as a ${data.user.role}. Please use the ${data.user.role} Login portal.`
        );
        return;
      }

      const session = {
        ...data.user,
        accessToken: data.accessToken,
      };
      setUserSession(session);
      localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
      setLoginForm((prev) => ({ ...prev, password: '' }));

      if (session.role === 'Donor') {
        setFormData((prev) => ({ ...prev, donor: prev.donor || session.name }));
        setActivePage('donor');
        setStatusNotice(`Signed in to Donor Hub as ${session.name}.`);
      } else {
        setVolunteerName(session.name);
        setActivePage('volunteer');
        setStatusNotice(`Signed in to Volunteer Hub as ${session.name}.`);
      }
    } catch (err) {
      console.error('Auth request failed:', err);
      setAuthError('Cannot reach auth server. Is uvicorn running on port 8000?');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogout = () => {
    const previousRole = userSession?.role || 'Volunteer';
    setUserSession(null);
    localStorage.removeItem(AUTH_STORAGE_KEY);
    setAuthError('');
    setLoginForm((prev) => ({ ...prev, password: '' }));
    setAuthMode('login');
    setPortalRole(previousRole === 'Donor' ? 'Donor' : 'Volunteer');
    setActivePage('login');
    setStatusNotice('');
  };

  const handleCopyPickupPlan = async () => {
    if (!isVolunteerAuthenticated || claimedBatches.length === 0) return;
    const activeName = (volunteerName || userSession?.name || '').trim();
    const header = `Surplus Food Router — Pickup Plan${activeName ? ` (${activeName})` : ''}`;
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
      alert('Could not copy automatically.');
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
      setGeoStatus('Type a city or street first (e.g., Porur, Chennai), or click the map.');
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
    if (!isVolunteerAuthenticated) {
      openPortalLogin('Volunteer');
      return;
    }
    const trimmed = (volunteerName || userSession.name || '').trim();
    try {
      const res = await fetch(`${API_URL}/${id}/claim`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${userSession.accessToken}`,
        },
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
      setStatusNotice(`Claimed "${updated.item}" for ${trimmed}.`);
    } catch (err) {
      console.error('Failed to claim batch:', err);
      alert('Network error claiming batch. Is uvicorn running?');
    }
  };

  const handleRelease = async (id) => {
    if (!isVolunteerAuthenticated) {
      openPortalLogin('Volunteer');
      return;
    }
    try {
      const res = await fetch(`${API_URL}/${id}/release`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${userSession.accessToken}`,
        },
      });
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
      setStatusNotice(`Released "${updated.item}" back to available.`);
    } catch (err) {
      console.error('Failed to release batch:', err);
      alert('Network error releasing batch. Is uvicorn running?');
    }
  };

  const handleMarkDelivered = async (id) => {
    if (!isVolunteerAuthenticated) {
      openPortalLogin('Volunteer');
      return;
    }
    setDeliveringId(id);
    try {
      const res = await fetch(`${API_URL}/${id}/deliver`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${userSession.accessToken}`,
        },
      });
      if (!res.ok) {
        const text = await res.text();
        alert(`Delivery update failed (${res.status}): ${text}`);
        await loadBatches();
        return;
      }
      const updated = await res.json();
      setBatches((prev) => prev.map((b) => (b.id === id ? updated : b)));
      setStatusNotice(`Marked "${updated.item}" as DELIVERED.`);
    } catch (err) {
      console.error('Failed to mark delivered:', err);
      alert('Network error marking batch delivered. Is uvicorn running?');
    } finally {
      setDeliveringId(null);
    }
  };

  const handleAddBatch = async (e) => {
    e.preventDefault();
    if (!isDonorAuthenticated) {
      openPortalLogin('Donor');
      return;
    }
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
      alert('Click the map to drop a pickup pin, or click Locate with a fuller address.');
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

    setSubmittingBatch(true);
    try {
      const res = await fetch(API_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${userSession.accessToken}`,
        },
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
      setFormData((prev) => ({
        donor: prev.donor,
        item: '',
        portions: 20,
        dietary: 'Veg',
        minsLeft: 60,
        address: '',
      }));
      setResolvedCoords(null);
      setGeoStatus('');
      setStatusNotice(`Published "${created.item}" for volunteers to claim.`);
    } catch (err) {
      console.error('Failed to add batch:', err);
      alert('Network error publishing batch. Is uvicorn running?');
    } finally {
      setSubmittingBatch(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#FAF9F6] text-slate-900">
      {/* Sticky Glass Navigation Bar — strictly role-gated */}
      <header className="sticky top-0 z-40 bg-white/85 backdrop-blur-md border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => setActivePage('home')}
            className="flex items-center gap-2.5 cursor-pointer text-left"
          >
            <div className="w-9 h-9 rounded-xl bg-emerald-900 text-amber-300 flex items-center justify-center shadow-sm">
              <Utensils className="w-4 h-4" />
            </div>
            <div className="leading-tight">
              <span className="font-bold text-slate-900 tracking-tight text-base">
                Surplus Food Router
              </span>
              <span className="hidden sm:block text-[11px] text-slate-500 font-medium">
                {isDonorAuthenticated
                  ? 'Donor Portal'
                  : isVolunteerAuthenticated
                  ? 'Volunteer Portal'
                  : 'Separate Donor & Volunteer Portals'}
              </span>
            </div>
          </button>

          <nav className="flex items-center gap-1 sm:gap-1.5 text-sm font-medium">
            <button
              type="button"
              onClick={() => setActivePage('home')}
              className={`px-3 py-1.5 rounded-lg transition cursor-pointer ${
                activePage === 'home'
                  ? 'bg-emerald-50 text-emerald-900 font-semibold'
                  : 'text-slate-600 hover:text-emerald-900 hover:bg-slate-100/70'
              }`}
            >
              Home
            </button>

            {isDonorAuthenticated && (
              <button
                type="button"
                onClick={() => setActivePage('donor')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition cursor-pointer ${
                  activePage === 'donor'
                    ? 'bg-amber-100/90 text-amber-950 font-semibold'
                    : 'text-slate-600 hover:text-amber-900 hover:bg-slate-100/70'
                }`}
              >
                <Store className="w-3.5 h-3.5" /> Donor Hub
              </button>
            )}

            {isVolunteerAuthenticated && (
              <button
                type="button"
                onClick={() => setActivePage('volunteer')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition cursor-pointer ${
                  activePage === 'volunteer'
                    ? 'bg-emerald-50 text-emerald-900 font-semibold'
                    : 'text-slate-600 hover:text-emerald-900 hover:bg-slate-100/70'
                }`}
              >
                <Truck className="w-3.5 h-3.5" /> Volunteer Hub
              </button>
            )}

            <button
              type="button"
              onClick={() => setActivePage('guide')}
              className={`hidden md:inline-flex px-3 py-1.5 rounded-lg transition cursor-pointer ${
                activePage === 'guide'
                  ? 'bg-emerald-50 text-emerald-900 font-semibold'
                  : 'text-slate-600 hover:text-emerald-900 hover:bg-slate-100/70'
              }`}
            >
              How It Works
            </button>
          </nav>

          <div className="flex items-center gap-2">
            {userSession ? (
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-slate-700 hover:text-slate-950 bg-slate-100 hover:bg-slate-200 px-3 py-2 rounded-xl transition cursor-pointer"
                title={`Signed in as ${userSession.name} (${userSession.role})`}
              >
                <LogOut className="w-4 h-4" />
                <span className="hidden sm:inline">
                  {userSession.name} ({userSession.role})
                </span>
              </button>
            ) : (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => openPortalLogin('Donor')}
                  className="inline-flex items-center gap-1 text-xs sm:text-sm font-semibold text-amber-950 bg-amber-100 hover:bg-amber-200 border border-amber-300 px-3 py-2 rounded-xl transition cursor-pointer"
                >
                  <Store className="w-3.5 h-3.5" /> Donor Login
                </button>
                <button
                  type="button"
                  onClick={() => openPortalLogin('Volunteer')}
                  className="inline-flex items-center gap-1 text-xs sm:text-sm font-semibold text-white bg-emerald-900 hover:bg-emerald-800 px-3 py-2 rounded-xl transition cursor-pointer"
                >
                  <Truck className="w-3.5 h-3.5 text-amber-300" /> Volunteer Login
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {errorMsg && (
        <div className="bg-red-600 text-white text-sm px-6 py-2.5 font-medium text-center">
          {errorMsg}
        </div>
      )}

      {statusNotice && (
        <div className="bg-emerald-900 text-emerald-50 text-xs sm:text-sm px-6 py-2 flex items-center justify-between max-w-7xl w-full mx-auto mt-3 rounded-xl">
          <span>{statusNotice}</span>
          <button
            type="button"
            onClick={() => setStatusNotice('')}
            className="text-emerald-200 hover:text-white font-semibold ml-4 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* PAGE 1: Home / Two Separate Logins */}
      {activePage === 'home' && (
        <section className="flex-1 bg-[#FAF9F6]">
          <div className="max-w-7xl mx-auto px-5 sm:px-8 py-14 lg:py-20">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
              <div className="lg:col-span-7 space-y-6">
                <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-900 bg-amber-100/80 border border-amber-200 px-3 py-1 rounded-full">
                  <Sparkles className="w-3.5 h-3.5 text-amber-600" />
                  Role-Isolated Access
                </div>

                <h1 className="text-4xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-slate-950 leading-[1.08]">
                  Rescue surplus meals before the clock runs out.
                </h1>

                <p className="text-base sm:text-lg text-slate-600 max-w-2xl leading-relaxed">
                  Donors and volunteers use separate logins and isolated dashboards. Logging in as a
                  Donor reveals only the Donor Hub; logging in as a Volunteer reveals only the
                  Volunteer Hub.
                </p>

                {userSession ? (
                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() => setActivePage(isDonorAuthenticated ? 'donor' : 'volunteer')}
                      className="inline-flex items-center gap-2 bg-emerald-900 hover:bg-emerald-800 text-white font-semibold px-6 py-3 rounded-xl shadow-sm transition cursor-pointer"
                    >
                      Open {userSession.role} Hub
                      <ArrowRight className="w-4 h-4 text-amber-300" />
                    </button>
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="inline-flex items-center gap-2 bg-white hover:bg-slate-50 text-slate-900 border border-slate-300 font-semibold px-5 py-3 rounded-xl transition cursor-pointer"
                    >
                      Switch Role (Sign Out)
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 max-w-xl">
                    <button
                      type="button"
                      onClick={() => openPortalLogin('Donor')}
                      className="p-5 rounded-2xl bg-white border border-amber-300 hover:border-amber-500 shadow-sm text-left transition cursor-pointer group"
                    >
                      <div className="flex items-center justify-between mb-2">
                        <span className="w-10 h-10 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center">
                          <Store className="w-5 h-5" />
                        </span>
                        <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-amber-700 transition" />
                      </div>
                      <p className="font-bold text-slate-950">Donor Login</p>
                      <p className="text-xs text-slate-600 mt-1">
                        Opens only the Donor Hub to post available food batches.
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => openPortalLogin('Volunteer')}
                      className="p-5 rounded-2xl bg-emerald-900 hover:bg-emerald-800 text-white shadow-sm text-left transition cursor-pointer group"
                    >
                      <div className="flex items-center justify-between mb-2">
                        <span className="w-10 h-10 rounded-xl bg-white/15 text-amber-300 flex items-center justify-center">
                          <Truck className="w-5 h-5" />
                        </span>
                        <ArrowRight className="w-4 h-4 text-emerald-200 group-hover:text-amber-300 transition" />
                      </div>
                      <p className="font-bold text-white">Volunteer Login</p>
                      <p className="text-xs text-emerald-100 mt-1">
                        Opens only the Volunteer Hub to claim orders & route pickups.
                      </p>
                    </button>
                  </div>
                )}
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
                      {rescuedPortions}{' '}
                      <span className="text-base font-medium text-slate-500">meals</span>
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5">
                      ~{savedKg} kg saved • {deliveredBatches.length} delivered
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
                      {co2AvoidedKg}{' '}
                      <span className="text-base font-medium text-slate-500">kg</span>
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5">Based on claimed & delivered meals</p>
                  </div>
                  <div className="w-11 h-11 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
                    <Leaf className="w-5 h-5" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* PAGE 2: Donor Hub (Strict Donor-only gate) */}
      {activePage === 'donor' && !isDonorAuthenticated && (
        <section className="flex-1 flex items-center justify-center px-5 py-14">
          <div className="bg-white rounded-3xl border border-amber-200 shadow-sm max-w-md w-full p-7 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-amber-100 text-amber-800 flex items-center justify-center mx-auto">
              <Store className="w-6 h-6" />
            </div>
            <h1 className="text-xl font-bold text-slate-950">Donor Login Required</h1>
            <p className="text-sm text-slate-600">
              The Donor Hub is only accessible after signing in with a Donor account.
            </p>
            <button
              type="button"
              onClick={() => openPortalLogin('Donor')}
              className="w-full py-2.5 bg-amber-500 hover:bg-amber-600 text-slate-950 font-semibold rounded-xl transition cursor-pointer"
            >
              Go to Donor Login
            </button>
          </div>
        </section>
      )}

      {activePage === 'donor' && isDonorAuthenticated && (
        <section className="max-w-7xl w-full mx-auto px-4 sm:px-8 py-8 flex-1">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6">
            <div>
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-amber-800 bg-amber-100 border border-amber-200 px-3 py-1 rounded-full mb-2">
                <Store className="w-3.5 h-3.5" /> Donor Hub • {userSession.name}
              </span>
              <h1 className="text-2xl font-bold tracking-tight text-slate-950">
                Post Available Surplus Food
              </h1>
              <p className="text-sm text-slate-600 mt-1">
                Publish what is ready for pickup. Volunteers will see and claim it in their own
                login portal.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Donor Post Form */}
            <div className="lg:col-span-7 bg-white rounded-3xl border border-slate-200 shadow-sm p-6">
              <form onSubmit={handleAddBatch} className="space-y-4 text-sm">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">
                      Donor / Kitchen Name
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="e.g., Annapoorna Bakery"
                      value={formData.donor}
                      onChange={(e) => setFormData({ ...formData, donor: e.target.value })}
                      className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Food Description</label>
                    <input
                      type="text"
                      required
                      placeholder="e.g., 25 boxes of veg biryani"
                      value={formData.item}
                      onChange={(e) => setFormData({ ...formData, item: e.target.value })}
                      className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Portions</label>
                    <input
                      type="number"
                      min="1"
                      required
                      value={formData.portions}
                      onChange={(e) => setFormData({ ...formData, portions: e.target.value })}
                      className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Dietary Tag</label>
                    <select
                      value={formData.dietary}
                      onChange={(e) => setFormData({ ...formData, dietary: e.target.value })}
                      className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600 bg-white"
                    >
                      <option value="Veg">Veg</option>
                      <option value="Non-Veg">Non-Veg</option>
                      <option value="Mixed">Mixed</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Valid (mins)</label>
                    <input
                      type="number"
                      min="1"
                      max="480"
                      required
                      value={formData.minsLeft}
                      onChange={(e) => setFormData({ ...formData, minsLeft: e.target.value })}
                      className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                </div>

                <div>
                  <label className="block font-medium text-slate-700 mb-1">Area / Address</label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      required
                      placeholder="e.g., Porur, Chennai"
                      value={formData.address}
                      onChange={(e) => {
                        setResolvedCoords(null);
                        setGeoStatus('');
                        setFormData({ ...formData, address: e.target.value });
                      }}
                      className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                    <button
                      type="button"
                      onClick={handleLookupAddress}
                      disabled={geocoding}
                      className="px-4 py-2.5 border border-slate-300 rounded-xl hover:bg-slate-100 text-slate-800 font-medium inline-flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-60"
                    >
                      <Search className="w-4 h-4" /> Locate
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-slate-600">
                    <span className="font-medium">Click map to drop exact pickup pin</span>
                    {resolvedCoords && (
                      <span className="tabular-nums text-emerald-800 font-medium">
                        {resolvedCoords.lat.toFixed(4)}, {resolvedCoords.lng.toFixed(4)}
                      </span>
                    )}
                  </div>
                  <div className="h-56 w-full rounded-2xl overflow-hidden border border-slate-300">
                    <MapContainer
                      center={pickerCenter}
                      zoom={12}
                      scrollWheelZoom={true}
                      className="h-full w-full"
                    >
                      <TileLayer
                        attribution="&copy; OpenStreetMap contributors"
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
                  <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5">
                    {geocoding ? 'Searching map coordinates…' : geoStatus}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={geocoding || submittingBatch}
                  className="w-full py-3 bg-emerald-900 hover:bg-emerald-800 text-white font-semibold rounded-xl transition cursor-pointer disabled:opacity-60 inline-flex items-center justify-center gap-2"
                >
                  <Plus className="w-4 h-4 text-amber-300" />
                  {submittingBatch
                    ? 'Publishing Batch…'
                    : geocoding
                    ? 'Locating Address…'
                    : 'Publish Available Batch'}
                </button>
              </form>
            </div>

            {/* Donor Active Postings Status */}
            <div className="lg:col-span-5 bg-white rounded-3xl border border-slate-200 shadow-sm p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-slate-950">
                  Posted Batches ({donorBatches.length})
                </h2>
                <span className="text-xs text-slate-500">Live claim & delivery status</span>
              </div>

              {donorBatches.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500 border border-dashed border-slate-300 rounded-2xl">
                  No batches posted yet.
                </div>
              ) : (
                <div className="space-y-3 max-h-[540px] overflow-y-auto pr-1">
                  {donorBatches.map((batch) => (
                    <div
                      key={batch.id}
                      className="p-4 rounded-2xl border border-slate-200 bg-slate-50/50 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="font-semibold text-slate-950">{batch.item}</p>
                          <p className="text-xs text-slate-600">
                            {batch.donor} • {batch.portions} portions • {batch.dietary}
                          </p>
                        </div>
                        <span
                          className={`text-xs font-semibold px-2.5 py-1 rounded-full tabular-nums ${
                            batch.status === 'DELIVERED'
                              ? 'bg-emerald-900 text-white'
                              : batch.status === 'CLAIMED'
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-sky-100 text-sky-800'
                          }`}
                        >
                          {batch.status === 'DELIVERED'
                            ? 'Delivered'
                            : batch.status === 'CLAIMED'
                            ? 'Claimed'
                            : formatCountdown(batch.expiresAt, nowTick)}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 flex items-center gap-1">
                        <MapPin className="w-3.5 h-3.5 shrink-0" /> {batch.address}
                      </p>
                      {batch.claimedBy && (
                        <p className="text-xs font-medium text-emerald-800">
                          {batch.status === 'DELIVERED' ? 'Delivered by' : 'Pickup assigned to'}{' '}
                          {batch.claimedBy}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* PAGE 3: Volunteer Hub (Strict Volunteer-only gate) */}
      {activePage === 'volunteer' && !isVolunteerAuthenticated && (
        <section className="flex-1 flex items-center justify-center px-5 py-14">
          <div className="bg-white rounded-3xl border border-emerald-200 shadow-sm max-w-md w-full p-7 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-emerald-100 text-emerald-900 flex items-center justify-center mx-auto">
              <Truck className="w-6 h-6" />
            </div>
            <h1 className="text-xl font-bold text-slate-950">Volunteer Login Required</h1>
            <p className="text-sm text-slate-600">
              The Volunteer Hub is only accessible after signing in with a Volunteer account.
            </p>
            <button
              type="button"
              onClick={() => openPortalLogin('Volunteer')}
              className="w-full py-2.5 bg-emerald-900 hover:bg-emerald-800 text-white font-semibold rounded-xl transition cursor-pointer"
            >
              Go to Volunteer Login
            </button>
          </div>
        </section>
      )}

      {activePage === 'volunteer' && isVolunteerAuthenticated && (
        <section className="max-w-7xl w-full mx-auto px-4 sm:px-8 py-8 flex-1">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6">
            <div>
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-emerald-900 bg-emerald-100 border border-emerald-200 px-3 py-1 rounded-full mb-2">
                <Truck className="w-3.5 h-3.5" /> Volunteer Hub • {userSession.name}
              </span>
              <h1 className="text-2xl font-bold tracking-tight text-slate-950">
                Claim & Route Orders
              </h1>
              <p className="text-sm text-slate-600 mt-1">
                Claim available batches, mark pickups delivered, copy a WhatsApp plan, or launch
                Google Maps.
              </p>
            </div>
            <div className="flex items-center gap-2 text-xs font-medium text-slate-600">
              <span className="inline-flex items-center gap-1.5 bg-white border border-slate-200 px-3 py-1.5 rounded-full">
                <PackageCheck className="w-3.5 h-3.5 text-emerald-700" /> {deliveredBatches.length}{' '}
                delivered
              </span>
              <span className="inline-flex items-center gap-1.5 bg-white border border-slate-200 px-3 py-1.5 rounded-full">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" /> Auto-expires unclaimed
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
                      type="button"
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
                  {['ALL', 'AVAILABLE', 'CLAIMED', 'DELIVERED'].map((status) => (
                    <button
                      key={status}
                      type="button"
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
                  No orders match your filters right now.
                </div>
              ) : (
                visibleBatches.map((batch) => {
                  const remainingMs = batch.expiresAt
                    ? Math.max(0, new Date(batch.expiresAt).getTime() - nowTick)
                    : 0;
                  const isUrgent = batch.status === 'AVAILABLE' && remainingMs <= 30 * 60 * 1000;
                  const isLarge = Number(batch.portions) >= 40;
                  const isSelected = batch.id === selectedId;
                  const isOwner =
                    batch.claimedByUserId != null &&
                    userSession?.id != null &&
                    batch.claimedByUserId === userSession.id;

                  const accentBorder =
                    batch.status === 'DELIVERED'
                      ? 'border-l-emerald-900'
                      : batch.status === 'CLAIMED'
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
                            batch.status === 'DELIVERED'
                              ? 'bg-emerald-900 text-white'
                              : batch.status === 'CLAIMED'
                              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                              : isUrgent
                              ? 'bg-amber-50 text-amber-800 border border-amber-200'
                              : 'bg-sky-50 text-sky-800 border border-sky-200'
                          }`}
                        >
                          {batch.status === 'DELIVERED'
                            ? 'Delivered'
                            : batch.status === 'CLAIMED'
                            ? 'Claimed'
                            : formatCountdown(batch.expiresAt, nowTick)}
                        </span>
                      </div>

                      {(isUrgent || isLarge) && batch.status === 'AVAILABLE' && (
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

                      {batch.claimedBy && (
                        <div className="mt-2.5 text-xs text-emerald-900 bg-emerald-50/80 border border-emerald-200/80 rounded-xl px-3 py-1.5 flex items-center justify-between">
                          <span>
                            {batch.status === 'DELIVERED' ? 'Delivered by' : 'Claimed by'}{' '}
                            <strong>{batch.claimedBy}</strong>
                          </span>
                          {batch.status === 'DELIVERED' && batch.deliveredAt ? (
                            <span className="text-emerald-700/80">
                              {new Date(batch.deliveredAt).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          ) : (
                            batch.claimedAt && (
                              <span className="text-emerald-700/80">
                                {new Date(batch.claimedAt).toLocaleTimeString([], {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                              </span>
                            )
                          )}
                        </div>
                      )}

                      <div className="mt-3.5">
                        {batch.status === 'AVAILABLE' && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleClaim(batch.id);
                            }}
                            className="w-full py-2 px-3 rounded-xl bg-emerald-900 hover:bg-emerald-800 text-white text-sm font-medium transition cursor-pointer"
                          >
                            Claim Pickup Order
                          </button>
                        )}

                        {batch.status === 'CLAIMED' && (
                          <div className="space-y-2">
                            {isOwner ? (
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={deliveringId === batch.id}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleMarkDelivered(batch.id);
                                  }}
                                  className="flex-1 py-2 px-3 rounded-xl bg-emerald-900 hover:bg-emerald-800 text-white text-sm font-medium transition cursor-pointer disabled:opacity-60 inline-flex items-center justify-center gap-1.5"
                                >
                                  <PackageCheck className="w-4 h-4 text-amber-300" />
                                  {deliveringId === batch.id ? 'Saving…' : 'Mark Delivered'}
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleRelease(batch.id);
                                  }}
                                  className="py-2 px-3 rounded-xl border border-slate-300 hover:bg-slate-100 text-slate-700 text-sm font-medium transition cursor-pointer"
                                >
                                  Release
                                </button>
                              </div>
                            ) : (
                              <div className="py-2 px-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-medium flex items-center justify-center gap-1.5">
                                <CheckCircle2 className="w-4 h-4" /> Locked by another volunteer
                              </div>
                            )}
                          </div>
                        )}

                        {batch.status === 'DELIVERED' && (
                          <div className="py-2 px-3 rounded-xl bg-emerald-950/5 border border-emerald-200 text-emerald-900 text-sm font-medium flex items-center justify-center gap-1.5">
                            <PackageCheck className="w-4 h-4 text-emerald-700" /> Completed Delivery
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
                    Claim at least <strong>2 active orders</strong> to calculate an OSRM route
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
                  attribution="&copy; OpenStreetMap contributors"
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
      )}

      {/* PAGE 4: How It Works */}
      {activePage === 'guide' && (
        <section className="max-w-7xl w-full mx-auto px-5 sm:px-8 py-14 flex-1">
          <div className="text-center max-w-xl mx-auto mb-10">
            <h1 className="text-3xl font-bold tracking-tight text-slate-950">How It Works</h1>
            <p className="text-sm text-slate-600 mt-2">
              Two separate login portals keep donor posting and volunteer pickup routing isolated.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {[
              {
                step: '01',
                title: 'Donor Login → Donor Hub',
                desc: 'Donors sign in through the Donor Login portal to post available portions, dietary tags, expiry windows, and map pins.',
              },
              {
                step: '02',
                title: 'Volunteer Login → Volunteer Hub',
                desc: 'Volunteers claim live orders, lock pickups, and mark completed rescues as Delivered.',
              },
              {
                step: '03',
                title: 'Multi-Stop OSRM Routing',
                desc: 'Signed-in volunteers claim two or more active stops to draw the driving route, copy a WhatsApp plan, or launch Google Maps.',
              },
            ].map((item) => (
              <div
                key={item.step}
                className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs"
              >
                <span className="inline-block text-xs font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-full mb-4">
                  Step {item.step}
                </span>
                <h2 className="text-lg font-semibold text-slate-950">{item.title}</h2>
                <p className="text-sm text-slate-600 mt-2 leading-relaxed">{item.desc}</p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* PAGE 5: Two Separate Login / Signup Portals */}
      {activePage === 'login' && (
        <section className="flex-1 flex items-center justify-center px-5 py-14">
          <div className="bg-white rounded-3xl border border-slate-200 shadow-sm max-w-md w-full p-7">
            <div className="grid grid-cols-2 gap-1.5 bg-slate-100 p-1 rounded-xl mb-5 text-xs font-semibold">
              <button
                type="button"
                onClick={() => {
                  setPortalRole('Donor');
                  setAuthError('');
                }}
                className={`py-2 rounded-lg transition cursor-pointer inline-flex items-center justify-center gap-1.5 ${
                  portalRole === 'Donor'
                    ? 'bg-amber-500 text-slate-950 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Store className="w-3.5 h-3.5" /> Donor Login
              </button>
              <button
                type="button"
                onClick={() => {
                  setPortalRole('Volunteer');
                  setAuthError('');
                }}
                className={`py-2 rounded-lg transition cursor-pointer inline-flex items-center justify-center gap-1.5 ${
                  portalRole === 'Volunteer'
                    ? 'bg-emerald-900 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Truck className="w-3.5 h-3.5" /> Volunteer Login
              </button>
            </div>

            <div className="flex items-center gap-2.5 mb-5">
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center ${
                  portalRole === 'Donor'
                    ? 'bg-amber-100 text-amber-900'
                    : 'bg-emerald-900 text-amber-300'
                }`}
              >
                <LogIn className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-xl font-bold text-slate-950">
                  {portalRole} {authMode === 'signup' ? 'Sign Up' : 'Login'}
                </h1>
                <p className="text-xs text-slate-500">
                  {portalRole === 'Donor'
                    ? 'Unlocks only the Donor Hub for posting surplus food.'
                    : 'Unlocks only the Volunteer Hub for claiming & routing orders.'}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5 bg-slate-100 p-1 rounded-xl mb-5 text-xs font-semibold">
              <button
                type="button"
                onClick={() => {
                  setAuthMode('login');
                  setAuthError('');
                }}
                className={`py-2 rounded-lg transition cursor-pointer ${
                  authMode === 'login'
                    ? 'bg-white text-slate-950 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode('signup');
                  setAuthError('');
                }}
                className={`py-2 rounded-lg transition cursor-pointer ${
                  authMode === 'signup'
                    ? 'bg-white text-slate-950 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Create {portalRole} Account
              </button>
            </div>

            <form onSubmit={handleAuthSubmit} className="space-y-4 text-sm">
              {authMode === 'signup' && (
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    {portalRole === 'Donor' ? 'Kitchen / Donor Name' : 'Volunteer / NGO Name'}
                  </label>
                  <input
                    type="text"
                    required
                    placeholder={
                      portalRole === 'Donor'
                        ? 'e.g., Annapoorna Bakery'
                        : 'e.g., Chennai Rescue Team'
                    }
                    value={loginForm.name}
                    onChange={(e) => setLoginForm((prev) => ({ ...prev, name: e.target.value }))}
                    className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>
              )}

              <div>
                <label className="block font-medium text-slate-700 mb-1">Email Address</label>
                <input
                  type="email"
                  required
                  placeholder="name@example.org"
                  value={loginForm.email}
                  onChange={(e) => setLoginForm((prev) => ({ ...prev, email: e.target.value }))}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">Password</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  placeholder="At least 6 characters"
                  value={loginForm.password}
                  onChange={(e) =>
                    setLoginForm((prev) => ({ ...prev, password: e.target.value }))
                  }
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              {authError && (
                <div className="flex items-start gap-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{authError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={authSubmitting}
                className={`w-full py-2.5 font-semibold rounded-xl transition cursor-pointer disabled:opacity-60 ${
                  portalRole === 'Donor'
                    ? 'bg-amber-500 hover:bg-amber-600 text-slate-950'
                    : 'bg-emerald-900 hover:bg-emerald-800 text-white'
                }`}
              >
                {authSubmitting
                  ? authMode === 'signup'
                    ? `Creating ${portalRole} Account…`
                    : `Signing In to ${portalRole} Hub…`
                  : authMode === 'signup'
                  ? `Create ${portalRole} Account`
                  : `Sign In to ${portalRole} Hub`}
              </button>
            </form>
          </div>
        </section>
      )}

      {/* Footer */}
      <footer className="mt-auto border-t border-slate-200 bg-white">
        <div className="max-w-7xl mx-auto px-5 sm:px-8 py-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500">
          <div className="flex items-center gap-2 font-medium text-slate-700">
            <Utensils className="w-4 h-4 text-emerald-800" />
            <span>Surplus Food Router</span>
          </div>
          <p>Built with FastAPI • React • Leaflet • OpenStreetMap • OSRM</p>
          <div className="flex items-center gap-4">
            {isDonorAuthenticated ? (
              <button
                type="button"
                onClick={() => setActivePage('donor')}
                className="hover:text-amber-800 font-medium transition cursor-pointer"
              >
                Donor Hub →
              </button>
            ) : isVolunteerAuthenticated ? (
              <button
                type="button"
                onClick={() => setActivePage('volunteer')}
                className="hover:text-emerald-900 font-medium transition cursor-pointer"
              >
                Volunteer Hub →
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => openPortalLogin('Donor')}
                  className="hover:text-amber-800 font-medium transition cursor-pointer"
                >
                  Donor Login
                </button>
                <button
                  type="button"
                  onClick={() => openPortalLogin('Volunteer')}
                  className="hover:text-emerald-900 font-medium transition cursor-pointer"
                >
                  Volunteer Login →
                </button>
              </>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
