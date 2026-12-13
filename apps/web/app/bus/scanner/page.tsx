'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  Bus,
  Camera,
  CameraOff,
  CheckCircle2,
  CloudOff,
  CloudUpload,
  Download,
  Flashlight,
  Keyboard,
  Loader2,
  MapPin,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Users,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { Navbar } from '@/components/layout/Navbar';
import { getRoleHome, useAuthStore } from '@/store/auth';
import { apiClient } from '@/lib/api';
import {
  BusDemoState,
  BusRouteStopRecord,
  BusScanLogRecord,
  BusTicketRecord,
  BusTripRecord,
  loadBusDemoState,
  saveBusDemoState,
  verifyDemoSignedToken,
} from '@/lib/bus-demo';

interface CachedManifest {
  tripId: string;
  tripCode: string;
  routeName: string;
  busName: string;
  fleetNumber: string;
  serviceDate: string;
  departureTime: string;
  onlineSeatCap: number;
  totalCapacity: number;
  manifestVersion: number;
  syncedAt: string;
  stops: BusRouteStopRecord[];
  tickets: Array<{
    id: string;
    ticketCode: string;
    qrToken: string;
    passengerName: string;
    passengerPhone: string;
    passengerIdLast4?: string | null;
    originStopOrder: number;
    destinationStopOrder: number;
    originStopName: string;
    destinationStopName: string;
    status: string;
    boardedAt?: string | null;
    boardedStopName?: string | null;
  }>;
}

interface PendingOfflineScan {
  id: string;
  tripId: string;
  rawInput: string;
  ticketCode: string;
  stopName: string;
  scannedAt: string;
}

interface ScanVerdict {
  ok: boolean;
  result: string;
  message: string;
  wasOffline?: boolean;
  ticket?: {
    ticketCode: string;
    passengerName: string;
    passengerPhone?: string;
    originStopName: string;
    destinationStopName: string;
    boardedAt?: string | null;
  } | null;
}

const OFFLINE_MANIFEST_PREFIX = 'famba_conductor_manifest_v1_';
const OFFLINE_QUEUE_KEY = 'famba_conductor_offline_scans_v1';

function playScanBeep(success: boolean) {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = success ? 'sine' : 'sawtooth';
    osc.frequency.value = success ? 880 : 220;
    gain.gain.value = 0.14;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (success ? 0.14 : 0.3));
    if (navigator.vibrate) {
      navigator.vibrate(success ? 120 : [180, 80, 180]);
    }
  } catch {
    // Ignore audio context blocks
  }
}

export default function ConductorScannerPage() {
  const router = useRouter();
  const { user, isAuthenticated, isHydrated } = useAuthStore();

  const [loading, setLoading] = useState(true);
  const [usingPreviewMode, setUsingPreviewMode] = useState(false);
  const [assignedTrips, setAssignedTrips] = useState<
    Array<{
      id: string;
      tripCode: string;
      routeName: string;
      busLabel: string;
      serviceDate: string;
      departureTime: string;
      paidCount: number;
      boardedCount: number;
    }>
  >([]);
  const [selectedTripId, setSelectedTripId] = useState<string>('');
  const [manifest, setManifest] = useState<CachedManifest | null>(null);
  const [activeStopName, setActiveStopName] = useState<string>('');
  const [manualInput, setManualInput] = useState('');
  const [verdict, setVerdict] = useState<ScanVerdict | null>(null);
  const [scanningBusy, setScanningBusy] = useState(false);

  // Offline PWA controls
  const [isOnline, setIsOnline] = useState(true);
  const [simulateOffline, setSimulateOffline] = useState(false);
  const [offlineQueue, setOfflineQueue] = useState<PendingOfflineScan[]>([]);
  const [syncingQueue, setSyncingQueue] = useState(false);

  // Camera state
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [torchOn, setTorchOn] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const lastScannedRef = useRef<{ value: string; ts: number }>({ value: '', ts: 0 });

  const effectiveOffline = !isOnline || simulateOffline;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    setIsOnline(navigator.onLine);
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    try {
      const savedQ = JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) || '[]');
      if (Array.isArray(savedQ)) setOfflineQueue(savedQ);
    } catch {
      setOfflineQueue([]);
    }

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const persistOfflineQueue = (next: PendingOfflineScan[]) => {
    setOfflineQueue(next);
    if (typeof window !== 'undefined') {
      localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(next));
    }
  };

  const cacheManifestLocally = (m: CachedManifest) => {
    if (typeof window !== 'undefined') {
      localStorage.setItem(`${OFFLINE_MANIFEST_PREFIX}${m.tripId}`, JSON.stringify(m));
    }
  };

  const readCachedManifest = (tripId: string): CachedManifest | null => {
    if (typeof window === 'undefined') return null;
    try {
      const raw = localStorage.getItem(`${OFFLINE_MANIFEST_PREFIX}${tripId}`);
      return raw ? (JSON.parse(raw) as CachedManifest) : null;
    } catch {
      return null;
    }
  };

  const buildLocalManifest = (state: BusDemoState, tripId: string): CachedManifest | null => {
    const trip = state.trips.find((t) => t.id === tripId);
    if (!trip) return null;
    const route = state.routes.find((r) => r.id === trip.routeId);
    const bus = state.buses.find((b) => b.id === trip.busId);
    const tickets = state.tickets
      .filter((tk) => tk.tripId === trip.id && ['PAID', 'BOARDED', 'ALIGHTED'].includes(tk.status))
      .map((tk) => ({
        id: tk.id,
        ticketCode: tk.ticketCode,
        qrToken: tk.qrToken,
        passengerName: tk.passengerName,
        passengerPhone: tk.passengerPhone,
        passengerIdLast4: tk.passengerIdLast4,
        originStopOrder: tk.originStopOrder,
        destinationStopOrder: tk.destinationStopOrder,
        originStopName: tk.originStopName,
        destinationStopName: tk.destinationStopName,
        status: tk.status,
        boardedAt: tk.boardedAt || null,
        boardedStopName: tk.boardedStopName || null,
      }));

    return {
      tripId: trip.id,
      tripCode: trip.tripCode,
      routeName: route?.name || 'Bus Route',
      busName: bus?.name || 'Coach',
      fleetNumber: bus?.fleetNumber || '',
      serviceDate: trip.serviceDate,
      departureTime: trip.departureTime,
      onlineSeatCap: trip.onlineSeatCap,
      totalCapacity: trip.totalCapacity,
      manifestVersion: trip.manifestVersion || 1,
      syncedAt: new Date().toISOString(),
      stops: route?.stops || [],
      tickets,
    };
  };

  const loadAssignedTrips = async () => {
    setLoading(true);
    try {
      const res = await apiClient.get('/bus/conductor/trips');
      const rows: any[] = res.data?.data || [];
      const mapped = rows.map((t) => ({
        id: t.id,
        tripCode: t.tripCode,
        routeName: t.route?.name || 'Assigned Route',
        busLabel: `${t.bus?.fleetNumber || ''} ${t.bus?.name || ''}`.trim(),
        serviceDate: String(t.serviceDate || '').slice(0, 10),
        departureTime: t.departureTime,
        paidCount: t.counts?.paid || 0,
        boardedCount: t.counts?.boarded || 0,
      }));
      setAssignedTrips(mapped);
      setUsingPreviewMode(false);
      if (mapped[0] && !selectedTripId) {
        setSelectedTripId(mapped[0].id);
      }
    } catch {
      // Preview fallback enforcing DEC-08 (conductors ONLY see explicitly assigned trips)
      const local = loadBusDemoState();
      let trips: BusTripRecord[] = local.trips.filter((t) => t.status !== 'CANCELLED');
      if (user?.role === 'BUS_CONDUCTOR') {
        const myStaff = local.conductors.find(
          (c) =>
            c.isActive &&
            (c.userId === user.id || c.user.email.toLowerCase() === user.email.toLowerCase())
        );
        trips = myStaff
          ? trips.filter((t) => t.assignedConductorStaffIds.includes(myStaff.id))
          : [];
      }

      const mapped = trips.slice(0, 10).map((t) => {
        const route = local.routes.find((r) => r.id === t.routeId);
        const bus = local.buses.find((b) => b.id === t.busId);
        const tks = local.tickets.filter(
          (tk) => tk.tripId === t.id && ['PAID', 'BOARDED', 'ALIGHTED'].includes(tk.status)
        );
        return {
          id: t.id,
          tripCode: t.tripCode,
          routeName: route?.name || 'Bus Route',
          busLabel: `${bus?.fleetNumber || ''} ${bus?.name || ''}`.trim(),
          serviceDate: t.serviceDate,
          departureTime: t.departureTime,
          paidCount: tks.length,
          boardedCount: tks.filter((tk) => tk.status === 'BOARDED' || tk.status === 'ALIGHTED').length,
        };
      });
      setAssignedTrips(mapped);
      setUsingPreviewMode(true);
      if (mapped[0] && !selectedTripId) {
        setSelectedTripId(mapped[0].id);
      }
    } finally {
      setLoading(false);
    }
  };

  const loadManifest = async (tripId: string) => {
    if (!tripId) return;
    if (effectiveOffline) {
      const cached = readCachedManifest(tripId);
      if (cached) {
        setManifest(cached);
        if (!activeStopName && cached.stops[0]) setActiveStopName(cached.stops[0].cityName);
      }
      return;
    }

    try {
      const res = await apiClient.get(`/bus/conductor/trips/${tripId}/manifest`);
      const data = res.data?.data;
      const m: CachedManifest = {
        tripId: data.trip.id,
        tripCode: data.trip.tripCode,
        routeName: data.trip.routeName,
        busName: data.trip.busName,
        fleetNumber: data.trip.fleetNumber,
        serviceDate: data.trip.serviceDate,
        departureTime: data.trip.departureTime,
        onlineSeatCap: data.trip.onlineSeatCap,
        totalCapacity: data.trip.totalCapacity,
        manifestVersion: data.manifestVersion,
        syncedAt: data.syncedAt,
        stops: data.trip.stops || [],
        tickets: data.tickets || [],
      };
      setManifest(m);
      cacheManifestLocally(m);
      if (!activeStopName && m.stops[0]) setActiveStopName(m.stops[0].cityName);
    } catch {
      const local = loadBusDemoState();
      const m = buildLocalManifest(local, tripId);
      if (m) {
        setManifest(m);
        cacheManifestLocally(m);
        if (!activeStopName && m.stops[0]) setActiveStopName(m.stops[0].cityName);
      }
    }
  };

  useEffect(() => {
    if (!isHydrated) return;
    if (!isAuthenticated) {
      router.replace('/auth/login?redirect=/bus/scanner');
      return;
    }
    if (
      user?.role !== 'BUS_CONDUCTOR' &&
      user?.role !== 'BUS_OPERATOR' &&
      user?.role !== 'ADMIN'
    ) {
      router.replace(getRoleHome(user?.role));
      return;
    }
    loadAssignedTrips();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHydrated, isAuthenticated, user, router]);

  useEffect(() => {
    if (selectedTripId) {
      setVerdict(null);
      loadManifest(selectedTripId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTripId]);

  const stopCamera = useCallback(() => {
    if (scanTimerRef.current) {
      window.clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
    setTorchOn(false);
  }, []);

  useEffect(() => () => stopCamera(), [stopCamera]);

  const evaluateOfflineOrLocalScan = useCallback(
    (raw: string, offlineFlag: boolean): ScanVerdict => {
      if (!manifest) {
        return { ok: false, result: 'NOT_FOUND', message: 'Sync a trip manifest first before scanning.' };
      }

      const trimmed = raw.trim();
      const nowIso = new Date().toISOString();
      let matchedTicket = null as CachedManifest['tickets'][number] | null;

      if (trimmed.startsWith('FMB2.') || trimmed.startsWith('FMB1.')) {
        // Offline signature check (for preview tokens) or exact cached token match (for HMAC server tokens)
        matchedTicket = manifest.tickets.find((t) => t.qrToken === trimmed) || null;
        if (!matchedTicket) {
          const parsed = verifyDemoSignedToken(trimmed);
          if (!parsed.valid) {
            return {
              ok: false,
              result: 'INVALID_SIGNATURE',
              message: 'FORGED OR INVALID QR SIGNATURE — Do not board.',
              wasOffline: offlineFlag,
            };
          }
          if (parsed.payload && parsed.payload.tr !== manifest.tripId) {
            return {
              ok: false,
              result: 'WRONG_TRIP',
              message: `WRONG BUS / TRIP — Ticket belongs to a different departure (${parsed.payload.c}).`,
              wasOffline: offlineFlag,
            };
          }
          matchedTicket = manifest.tickets.find((t) => t.id === parsed.payload?.t) || null;
        }
      } else {
        const codeUpper = trimmed.toUpperCase();
        matchedTicket = manifest.tickets.find((t) => t.ticketCode.toUpperCase() === codeUpper) || null;
        if (!matchedTicket && usingPreviewMode) {
          const allLocal = loadBusDemoState();
          const otherTripTicket = allLocal.tickets.find((t) => t.ticketCode.toUpperCase() === codeUpper);
          if (otherTripTicket) {
            if (otherTripTicket.tripId !== manifest.tripId) {
              return {
                ok: false,
                result: 'WRONG_TRIP',
                message: `WRONG BUS / TRIP — Ticket ${otherTripTicket.ticketCode} is booked for ${otherTripTicket.routeName} (${otherTripTicket.tripCode}).`,
                wasOffline: offlineFlag,
              };
            }
            if (otherTripTicket.status === 'HELD' || otherTripTicket.status === 'EXPIRED') {
              return {
                ok: false,
                result: 'UNPAID_OR_EXPIRED',
                message: 'UNPAID / EXPIRED TICKET — Payment has not settled.',
                wasOffline: offlineFlag,
              };
            }
          }
        }
      }

      if (!matchedTicket) {
        return {
          ok: false,
          result: 'NOT_FOUND',
          message: `Ticket "${trimmed.slice(0, 20)}" not found on this bus manifest.`,
          wasOffline: offlineFlag,
        };
      }

      if (matchedTicket.status === 'BOARDED' || matchedTicket.status === 'ALIGHTED') {
        return {
          ok: false,
          result: 'ALREADY_BOARDED',
          message: `DUPLICATE SCAN — ${matchedTicket.passengerName} already boarded at ${matchedTicket.boardedStopName || matchedTicket.originStopName} (${matchedTicket.boardedAt ? new Date(matchedTicket.boardedAt).toLocaleTimeString() : 'earlier'}).`,
          wasOffline: offlineFlag,
          ticket: matchedTicket,
        };
      }

      // Valid single-use boarding
      const updatedManifest: CachedManifest = {
        ...manifest,
        tickets: manifest.tickets.map((t) =>
          t.id === matchedTicket!.id
            ? {
                ...t,
                status: 'BOARDED',
                boardedAt: nowIso,
                boardedStopName: activeStopName || t.originStopName,
              }
            : t
        ),
      };
      setManifest(updatedManifest);
      cacheManifestLocally(updatedManifest);

      if (offlineFlag) {
        const clientScanId =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `off-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const queued: PendingOfflineScan = {
          id: clientScanId,
          tripId: manifest.tripId,
          rawInput: trimmed,
          ticketCode: matchedTicket.ticketCode,
          stopName: activeStopName || matchedTicket.originStopName,
          scannedAt: nowIso,
        };
        persistOfflineQueue([queued, ...offlineQueue]);
      } else if (usingPreviewMode) {
        const st = loadBusDemoState();
        const nextTickets: BusTicketRecord[] = st.tickets.map((t) =>
          t.id === matchedTicket!.id
            ? {
                ...t,
                status: 'BOARDED',
                boardedAt: nowIso,
                boardedStopName: activeStopName || t.originStopName,
              }
            : t
        );
        const logEntry: BusScanLogRecord = {
          id: `log-${Date.now()}`,
          tripId: manifest.tripId,
          ticketId: matchedTicket.id,
          scannedCode: matchedTicket.ticketCode,
          scannedByName: user ? `${user.firstName} ${user.lastName}` : 'Conductor',
          result: 'VALID_BOARDED',
          scannedAt: nowIso,
          wasOffline: false,
          stopName: activeStopName || matchedTicket.originStopName,
        };
        saveBusDemoState({ ...st, tickets: nextTickets, scanLogs: [logEntry, ...st.scanLogs] });
      }

      return {
        ok: true,
        result: 'VALID_BOARDED',
        message: `VALID PASS — Board ${matchedTicket.passengerName} (${matchedTicket.originStopName} → ${matchedTicket.destinationStopName}).`,
        wasOffline: offlineFlag,
        ticket: {
          ...matchedTicket,
          boardedAt: nowIso,
        },
      };
    },
    [manifest, activeStopName, offlineQueue, usingPreviewMode, user]
  );

  const processScan = useCallback(
    async (rawInput: string) => {
      const cleaned = rawInput.trim();
      if (!cleaned || !selectedTripId || scanningBusy) return;

      setScanningBusy(true);
      try {
        if (effectiveOffline || usingPreviewMode) {
          const localVerdict = evaluateOfflineOrLocalScan(cleaned, effectiveOffline);
          setVerdict(localVerdict);
          playScanBeep(localVerdict.ok);
        } else {
          const isSigned = cleaned.startsWith('FMB2.') || cleaned.startsWith('FMB1.');
          const res = await apiClient.post(`/bus/conductor/trips/${selectedTripId}/scan`, {
            qrToken: isSigned ? cleaned : undefined,
            ticketCode: isSigned ? undefined : cleaned,
            stopName: activeStopName || undefined,
            deviceId: 'pwa-conductor-web',
          });
          const v: ScanVerdict = res.data?.data;
          setVerdict(v);
          playScanBeep(Boolean(v?.ok));
          if (v?.ok) {
            await loadManifest(selectedTripId);
          }
        }
        setManualInput('');
      } catch (err: any) {
        // Fallback smoothly to cached offline manifest if network drops mid-scan
        const fallbackVerdict = evaluateOfflineOrLocalScan(cleaned, true);
        setVerdict(fallbackVerdict);
        playScanBeep(fallbackVerdict.ok);
      } finally {
        setScanningBusy(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedTripId, scanningBusy, effectiveOffline, usingPreviewMode, evaluateOfflineOrLocalScan, activeStopName]
  );

  const startCamera = async () => {
    setCameraError(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera API requires HTTPS or localhost. Use manual fallback code below.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      }, 60);

      const BarcodeDetectorCtor = (window as any).BarcodeDetector;
      if (BarcodeDetectorCtor) {
        const detector = new BarcodeDetectorCtor({ formats: ['qr_code'] });
        scanTimerRef.current = window.setInterval(async () => {
          if (!videoRef.current || videoRef.current.readyState < 2) return;
          try {
            const codes = await detector.detect(videoRef.current);
            if (codes?.[0]?.rawValue) {
              const val = String(codes[0].rawValue);
              const now = Date.now();
              if (lastScannedRef.current.value === val && now - lastScannedRef.current.ts < 3500) {
                return;
              }
              lastScannedRef.current = { value: val, ts: now };
              processScan(val);
            }
          } catch {
            // Frame detection error; continue polling
          }
        }, 350);
      } else {
        setCameraError(
          'Live QR scanning works automatically on Android Chrome. On this device, enter the ticket code below.'
        );
      }
    } catch (err: any) {
      setCameraError(err?.message || 'Camera permission denied. Use manual 6-char code fallback below.');
    }
  };

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()?.[0];
    if (!track) return;
    try {
      const next = !torchOn;
      await (track as any).applyConstraints({ advanced: [{ torch: next }] });
      setTorchOn(next);
    } catch {
      setCameraError('Flashlight torch is not supported on this device.');
    }
  };

  const handleSyncOfflineQueue = async () => {
    if (effectiveOffline || offlineQueue.length === 0) return;
    setSyncingQueue(true);
    try {
      const forTrip = offlineQueue.filter((q) => q.tripId === selectedTripId);
      if (!usingPreviewMode && forTrip.length > 0) {
        await apiClient.post(`/bus/conductor/trips/${selectedTripId}/sync-scans`, {
          scans: forTrip.map((q) => {
            const isSigned = q.rawInput.startsWith('FMB2.') || q.rawInput.startsWith('FMB1.');
            return {
              clientScanId: q.id,
              qrToken: isSigned ? q.rawInput : undefined,
              ticketCode: isSigned ? undefined : q.rawInput,
              scannedAt: q.scannedAt,
              stopName: q.stopName,
              deviceId: 'pwa-conductor-web',
            };
          }),
        });
      } else if (usingPreviewMode) {
        const st = loadBusDemoState();
        let nextTickets = [...st.tickets];
        const newLogs: BusScanLogRecord[] = [];
        for (const q of forTrip) {
          nextTickets = nextTickets.map((t) =>
            t.ticketCode === q.ticketCode
              ? { ...t, status: 'BOARDED', boardedAt: q.scannedAt, boardedStopName: q.stopName }
              : t
          );
          newLogs.push({
            id: `log-sync-${q.id}`,
            tripId: q.tripId,
            scannedCode: q.ticketCode,
            scannedByName: user ? `${user.firstName} ${user.lastName}` : 'Conductor',
            result: 'VALID_BOARDED',
            scannedAt: q.scannedAt,
            wasOffline: true,
            stopName: q.stopName,
          });
        }
        saveBusDemoState({ ...st, tickets: nextTickets, scanLogs: [...newLogs, ...st.scanLogs] });
      }
      persistOfflineQueue(offlineQueue.filter((q) => q.tripId !== selectedTripId));
      await loadManifest(selectedTripId);
    } finally {
      setSyncingQueue(false);
    }
  };

  const stopAlightingSummary = useMemo(() => {
    if (!manifest) return [];
    return [...manifest.stops]
      .sort((a, b) => a.stopOrder - b.stopOrder)
      .map((s) => {
        const boarding = manifest.tickets.filter((t) => t.originStopOrder === s.stopOrder);
        const alighting = manifest.tickets.filter((t) => t.destinationStopOrder === s.stopOrder);
        return {
          ...s,
          boardingCount: boarding.length,
          boardedCount: boarding.filter((t) => t.status === 'BOARDED').length,
          alighting,
        };
      });
  }, [manifest]);

  if (!isHydrated || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0B192C]">
        <Loader2 className="w-8 h-8 animate-spin text-emerald-400" />
      </div>
    );
  }

  const paidTotal = manifest?.tickets.length || 0;
  const boardedTotal = manifest?.tickets.filter((t) => t.status === 'BOARDED' || t.status === 'ALIGHTED').length || 0;
  const pendingForTrip = offlineQueue.filter((q) => q.tripId === selectedTripId).length;

  return (
    <div className="min-h-screen bg-[#0B192C] text-white flex flex-col">
      <Navbar />

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 pt-24 pb-12 space-y-5">
        {/* Top Status & Connectivity Bar */}
        <div className="bg-slate-900/90 border border-slate-700/80 rounded-3xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-[#008767]/20 border border-[#008767]/40 flex items-center justify-center shrink-0">
              <QrCode className="w-6 h-6 text-emerald-400" />
            </div>
            <div>
              <p className="text-[10px] font-extrabold uppercase tracking-widest text-emerald-400">
                Bus Boarding Scanner
              </p>
              <h1 className="font-display font-extrabold text-lg sm:text-xl text-white">
                {user?.firstName} {user?.lastName} — Ticket Scanner
              </h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSimulateOffline(!simulateOffline)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border transition ${
                effectiveOffline
                  ? 'bg-amber-500/20 border-amber-400/50 text-amber-300'
                  : 'bg-emerald-500/15 border-emerald-400/30 text-emerald-300'
              }`}
            >
              {effectiveOffline ? <WifiOff className="w-3.5 h-3.5" /> : <Wifi className="w-3.5 h-3.5" />}
              <span>{effectiveOffline ? 'Offline Mode' : 'Online'}</span>
            </button>

            {pendingForTrip > 0 && !effectiveOffline && (
              <button
                type="button"
                disabled={syncingQueue}
                onClick={handleSyncOfflineQueue}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-extrabold transition"
              >
                <CloudUpload className="w-3.5 h-3.5" />
                <span>Sync {pendingForTrip} Offline Scan{pendingForTrip > 1 ? 's' : ''}</span>
              </button>
            )}
          </div>
        </div>

        {/* Assigned Trip Selector */}
        {assignedTrips.length === 0 ? (
          <div className="bg-slate-900/90 border border-slate-700 rounded-3xl p-10 text-center space-y-2">
            <Bus className="w-10 h-10 text-slate-500 mx-auto" />
            <h2 className="font-display font-bold text-lg">No Trips Assigned to You</h2>
            <p className="text-xs text-slate-400 max-w-md mx-auto">
              Ask your Bus Operations Manager to explicitly assign your conductor profile to today&apos;s departure in <code className="text-emerald-300">/bus-ops</code>.
            </p>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
              <div className="md:col-span-6 bg-slate-900/90 border border-slate-700/80 rounded-2xl p-4 space-y-2">
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                  Active Assigned Departure
                </label>
                <select
                  value={selectedTripId}
                  onChange={(e) => setSelectedTripId(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-800 border border-slate-600 text-sm font-bold text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  {assignedTrips.map((tr) => (
                    <option key={tr.id} value={tr.id}>
                      {tr.tripCode} — {tr.routeName} ({tr.serviceDate})
                    </option>
                  ))}
                </select>
                {manifest && (
                  <p className="text-[11px] text-slate-400 flex items-center justify-between pt-1">
                    <span>
                      {manifest.fleetNumber} • {manifest.busName}
                    </span>
                    <button
                      type="button"
                      onClick={() => loadManifest(selectedTripId)}
                      className="inline-flex items-center gap-1 text-emerald-400 font-bold hover:underline"
                    >
                      <Download className="w-3 h-3" /> Refresh Offline Cache
                    </button>
                  </p>
                )}
              </div>

              <div className="md:col-span-3 bg-slate-900/90 border border-slate-700/80 rounded-2xl p-4 space-y-2">
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                  Current Boarding Stop
                </label>
                <select
                  value={activeStopName}
                  onChange={(e) => setActiveStopName(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-800 border border-slate-600 text-xs font-bold text-white"
                >
                  {(manifest?.stops || []).map((s) => (
                    <option key={s.id} value={s.cityName}>
                      {s.stopOrder + 1}. {s.cityName}
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-3 bg-slate-900/90 border border-slate-700/80 rounded-2xl p-4 flex items-center justify-around text-center">
                <div>
                  <p className="text-2xl font-display font-black text-emerald-400">{boardedTotal}</p>
                  <p className="text-[10px] font-bold uppercase text-slate-400">Boarded</p>
                </div>
                <div className="h-8 w-px bg-slate-700" />
                <div>
                  <p className="text-2xl font-display font-black text-white">{paidTotal}</p>
                  <p className="text-[10px] font-bold uppercase text-slate-400">Paid Online</p>
                </div>
              </div>
            </div>

            {/* HUGE HIGH-CONTRAST GREEN / RED SCAN VERDICT BANNER */}
            {verdict && (
              <div
                className={`rounded-3xl p-5 sm:p-6 border-2 shadow-2xl transition-all ${
                  verdict.ok
                    ? 'bg-emerald-600 border-emerald-300 text-white'
                    : 'bg-red-600 border-red-300 text-white'
                }`}
              >
                <div className="flex items-start gap-4">
                  {verdict.ok ? (
                    <CheckCircle2 className="w-10 h-10 shrink-0 text-white" />
                  ) : (
                    <XCircle className="w-10 h-10 shrink-0 text-white" />
                  )}
                  <div className="space-y-1.5 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-black uppercase tracking-widest bg-black/25 px-2.5 py-0.5 rounded-full">
                        {verdict.result.replace(/_/g, ' ')}
                      </span>
                      {verdict.wasOffline && (
                        <span className="text-[11px] font-bold bg-black/25 px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                          <CloudOff className="w-3 h-3" /> Validated Offline (Queued)
                        </span>
                      )}
                    </div>
                    <p className="text-lg sm:text-xl font-display font-extrabold leading-snug">
                      {verdict.message}
                    </p>
                    {verdict.ticket && (
                      <div className="pt-2 grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs bg-black/20 p-3 rounded-2xl">
                        <div>
                          <span className="opacity-75 block text-[10px] uppercase">Passenger</span>
                          <strong>{verdict.ticket.passengerName}</strong> ({verdict.ticket.ticketCode})
                        </div>
                        <div>
                          <span className="opacity-75 block text-[10px] uppercase">Boarding Stop</span>
                          <strong>{verdict.ticket.originStopName}</strong>
                        </div>
                        <div>
                          <span className="opacity-75 block text-[10px] uppercase">Drop-Off Stop</span>
                          <strong className="underline">{verdict.ticket.destinationStopName}</strong>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Scanner + Manual Fallback + Manifest Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Left: Camera + Manual Entry */}
              <div className="lg:col-span-6 space-y-4">
                <div className="bg-slate-900/90 border border-slate-700/80 rounded-3xl p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="font-display font-extrabold text-sm flex items-center gap-2">
                      <Camera className="w-4 h-4 text-emerald-400" /> Camera QR Scanner
                    </h2>
                    <div className="flex items-center gap-2">
                      {cameraActive && (
                        <button
                          type="button"
                          onClick={toggleTorch}
                          className={`px-3 py-1.5 rounded-xl text-xs font-bold border inline-flex items-center gap-1 ${
                            torchOn
                              ? 'bg-amber-400 text-slate-950 border-amber-300'
                              : 'bg-slate-800 text-slate-300 border-slate-600'
                          }`}
                        >
                          <Flashlight className="w-3.5 h-3.5" /> Torch
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={cameraActive ? stopCamera : startCamera}
                        className={`px-3.5 py-1.5 rounded-xl text-xs font-extrabold inline-flex items-center gap-1.5 ${
                          cameraActive
                            ? 'bg-red-500/20 text-red-300 border border-red-400/40'
                            : 'bg-[#008767] hover:bg-[#007358] text-white'
                        }`}
                      >
                        {cameraActive ? <CameraOff className="w-3.5 h-3.5" /> : <Camera className="w-3.5 h-3.5" />}
                        <span>{cameraActive ? 'Stop Camera' : 'Start Camera'}</span>
                      </button>
                    </div>
                  </div>

                  {cameraActive ? (
                    <div className="relative rounded-2xl overflow-hidden bg-black aspect-video border border-emerald-500/40">
                      <video ref={videoRef} playsInline muted className="w-full h-full object-cover" />
                      <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                        <div className="w-44 h-44 border-2 border-emerald-400 rounded-2xl shadow-[0_0_0_999px_rgba(0,0,0,0.45)]" />
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-2xl bg-slate-950/70 border border-dashed border-slate-700 py-8 px-4 text-center space-y-2">
                      <QrCode className="w-10 h-10 text-slate-600 mx-auto" />
                      <p className="text-xs text-slate-400">
                        Tap <strong>Start Camera</strong> to scan passenger QR tickets, or enter the ticket code below.
                      </p>
                    </div>
                  )}

                  {cameraError && (
                    <p className="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-400/30 rounded-xl px-3 py-2">
                      {cameraError}
                    </p>
                  )}

                  {/* Manual 6-char Code / Signed Token Fallback */}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      processScan(manualInput);
                    }}
                    className="space-y-2 pt-2 border-t border-slate-800"
                  >
                    <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                      <Keyboard className="w-3.5 h-3.5 text-emerald-400" /> Enter Ticket Code
                    </label>
                    <div className="flex gap-2">
                      <input
                        value={manualInput}
                        onChange={(e) => setManualInput(e.target.value)}
                        placeholder="e.g. FMB-7K29AP"
                        className="flex-1 px-3.5 py-2.5 rounded-xl bg-slate-800 border border-slate-600 text-xs font-mono font-bold text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      />
                      <button
                        type="submit"
                        disabled={scanningBusy || !manualInput.trim()}
                        className="px-4 py-2.5 rounded-xl bg-[#008767] hover:bg-[#007358] disabled:opacity-40 text-white text-xs font-extrabold"
                      >
                        Verify
                      </button>
                    </div>
                  </form>
                </div>

                {/* Per-Stop Alighting Alerts (Option A Segment-Aware Capacity Safeguard) */}
                <div className="bg-slate-900/90 border border-slate-700/80 rounded-3xl p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="font-display font-extrabold text-sm flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-400" /> Stop Drop-Off Alerts
                    </h2>
                    <span className="text-[10px] font-bold text-slate-400">By Stop</span>
                  </div>
                  <div className="space-y-2">
                    {stopAlightingSummary.map((s) => (
                      <div
                        key={s.id}
                        className="p-3 rounded-2xl bg-slate-800/70 border border-slate-700/70 text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-white flex items-center gap-1.5">
                            <MapPin className="w-3.5 h-3.5 text-emerald-400" />
                            {s.stopOrder + 1}. {s.cityName}
                          </span>
                          <div className="flex items-center gap-2 text-[11px]">
                            <span className="text-emerald-300 font-bold">+{s.boardingCount} board</span>
                            <span className="text-amber-300 font-bold">-{s.alighting.length} alight</span>
                          </div>
                        </div>
                        {s.alighting.length > 0 && (
                          <p className="text-[11px] text-amber-200/90 pl-5">
                            Drop-off here:{' '}
                            {s.alighting.map((p) => `${p.passengerName} (${p.ticketCode})`).join(', ')}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Right: Offline-Cached Trip Passenger Manifest */}
              <div className="lg:col-span-6 bg-slate-900/90 border border-slate-700/80 rounded-3xl p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="font-display font-extrabold text-sm flex items-center gap-2">
                      <Users className="w-4 h-4 text-emerald-400" /> Passenger List ({paidTotal})
                    </h2>
                    {manifest && (
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Updated {new Date(manifest.syncedAt).toLocaleTimeString()}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => loadManifest(selectedTripId)}
                    className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-400"
                    title="Refresh Manifest"
                  >
                    <RefreshCw className="w-4 h-4" />
                  </button>
                </div>

                {!manifest || manifest.tickets.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-8 bg-slate-950/40 rounded-2xl">
                    No paid online tickets on this departure yet.
                  </p>
                ) : (
                  <div className="space-y-2.5 max-h-[540px] overflow-y-auto pr-1">
                    {manifest.tickets.map((tk) => (
                      <div
                        key={tk.id}
                        className="p-3.5 rounded-2xl bg-slate-800/80 border border-slate-700 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <p className="font-bold text-sm text-white truncate">{tk.passengerName}</p>
                            <span className="font-mono text-[11px] font-bold text-emerald-300">
                              {tk.ticketCode}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-300 truncate mt-0.5">
                            {tk.originStopName} → <strong className="text-amber-300">{tk.destinationStopName}</strong>
                          </p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {tk.status === 'BOARDED' ? (
                            <button
                              type="button"
                              onClick={() => processScan(tk.qrToken)}
                              className="px-2.5 py-1.5 rounded-xl bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 text-[11px] font-bold"
                              title="Click to test duplicate screenshot rejection"
                            >
                              BOARDED
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => processScan(tk.qrToken)}
                              className="px-3 py-1.5 rounded-xl bg-[#008767] hover:bg-[#007358] text-white text-[11px] font-extrabold inline-flex items-center gap-1"
                            >
                              <ShieldCheck className="w-3.5 h-3.5" /> Scan Now
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
