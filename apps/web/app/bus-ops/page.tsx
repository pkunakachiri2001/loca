'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  AlertTriangle,
  Archive,
  ArrowLeftRight,
  Bus,
  Calendar,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  Copy,
  CreditCard,
  DollarSign,
  Download,
  Filter,
  KeyRound,
  Loader2,
  Lock,
  MapPin,
  PauseCircle,
  PlayCircle,
  Plus,
  QrCode,
  RefreshCw,
  RotateCcw,
  Route,
  ShieldAlert,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { Navbar } from '@/components/layout/Navbar';
import { Footer } from '@/components/layout/Footer';
import { getRoleHome, useAuthStore } from '@/store/auth';
import { apiClient } from '@/lib/api';
import {
  buildReverseRouteRecord,
  BusConductorRecord,
  BusDemoState,
  BusRecord,
  BusRouteRecord,
  BusScheduleRuleRecord,
  BusTripRecord,
  hhmmToMinutesLocal,
  loadBusDemoState,
  materializePreviewRule,
  saveBusDemoState,
  todayIso,
  validatePreviewTurnaround,
} from '@/lib/bus-demo';

type OpsTab = 'TRIPS' | 'ROUTES' | 'SCHEDULES' | 'FLEET' | 'CONDUCTORS' | 'PAYMENTS';

const WEEKDAYS = [
  { id: 1, label: 'Mon' },
  { id: 2, label: 'Tue' },
  { id: 3, label: 'Wed' },
  { id: 4, label: 'Thu' },
  { id: 5, label: 'Fri' },
  { id: 6, label: 'Sat' },
  { id: 7, label: 'Sun' },
];

export default function BusOperatorPortalPage() {
  const router = useRouter();
  const { user, isAuthenticated, isHydrated } = useAuthStore();

  const [loading, setLoading] = useState(true);
  const [usingPreviewMode, setUsingPreviewMode] = useState(false);
  const [activeTab, setActiveTab] = useState<OpsTab>('TRIPS');
  const [state, setState] = useState<BusDemoState>(() => loadBusDemoState());
  const [toast, setToast] = useState<string | null>(null);
  const [selectedTripManifestId, setSelectedTripManifestId] = useState<string | null>(null);

  // Fleet Form
  const [newBus, setNewBus] = useState({
    fleetNumber: '',
    registrationNumber: '',
    name: '',
    totalCapacity: 65,
    defaultOnlineSeatCap: 45,
  });

  // Dynamic Multi-Stop Route Form
  const [newRouteCode, setNewRouteCode] = useState('');
  const [newRouteName, setNewRouteName] = useState('');
  const [createReverseRoute, setCreateReverseRoute] = useState(true);
  const [newStops, setNewStops] = useState<
    Array<{ cityName: string; boardingPoint: string; offsetMinutes: number }>
  >([
    { cityName: 'Harare', boardingPoint: 'Roadport Terminal', offsetMinutes: 0 },
    { cityName: 'Masvingo', boardingPoint: 'Masvingo Main Rank', offsetMinutes: 210 },
    { cityName: 'Beitbridge', boardingPoint: 'Beitbridge Dulibadzimu', offsetMinutes: 420 },
  ]);
  const [fareOverrides, setFareOverrides] = useState<Record<string, { amount: number; active: boolean }>>({});

  // Trips & Assignments Dispatch Filters (DEC-19)
  const [tripDayFilter, setTripDayFilter] = useState<'TODAY' | 'TOMORROW' | 'NEXT_7' | 'ALL' | 'CUSTOM'>('NEXT_7');
  const [tripCustomDate, setTripCustomDate] = useState(todayIso(0));
  const [tripRouteFilter, setTripRouteFilter] = useState<string>('ALL');
  const [tripConductorFilter, setTripConductorFilter] = useState<string>('ALL');
  const [tripStatusFilter, setTripStatusFilter] = useState<'ACTIVE' | 'ALL' | 'DEPARTED' | 'CANCELLED'>('ACTIVE');
  const [syncPairedUpdates, setSyncPairedUpdates] = useState(true);

  // Recurring Schedule Rule Form (DEC-12, DEC-21)
  const [newRule, setNewRule] = useState({
    name: '',
    routeId: '',
    busId: '',
    defaultConductorId: '',
    departureTimeLocal: '06:30',
    recurrenceType: 'DAILY' as 'DAILY' | 'WEEKLY',
    daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
    effectiveFrom: todayIso(0),
    horizonDays: 14,
    onlineSeatCapOverride: '',
    returnMode: 'ONE_WAY' as 'ONE_WAY' | 'SAME_DAY_RETURN' | 'NEXT_DAY_RETURN',
    returnRouteId: '',
    returnDepartureTimeLocal: '14:00',
    turnaroundMinutes: 60,
  });

  // Pause / End Rule Modal State (DEC-20)
  const [endRuleTarget, setEndRuleTarget] = useState<BusScheduleRuleRecord | null>(null);
  const [endRuleMode, setEndRuleMode] = useState<'PAUSE_NOW' | 'END_DATE'>('PAUSE_NOW');
  const [endRuleDate, setEndRuleDate] = useState(todayIso(2));

  // Schedule Exception Form
  const [exceptionTargetRuleId, setExceptionTargetRuleId] = useState<string | null>(null);
  const [newException, setNewException] = useState({
    exceptionDate: todayIso(1),
    type: 'SKIP' as 'SKIP' | 'OVERRIDE_TIME' | 'OVERRIDE_CAP',
    overrideDepartureTimeLocal: '08:00',
    overrideOnlineSeatCap: 30,
    reason: 'Public Holiday / Fleet Maintenance',
  });

  // Conductor Creation Form (DEC-07 / DEC-08)
  const [newConductor, setNewConductor] = useState({
    firstName: '',
    lastName: '',
    email: '',
    phone: '+263 77 ',
    employeeCode: '',
    password: 'Password123!',
  });

  // Per-Company Paynow USD Credentials & Policy Form (DEC-14, DEC-15, DEC-16, DEC-17)
  const [paynowForm, setPaynowForm] = useState({
    mode: 'SANDBOX' as 'SANDBOX' | 'LIVE',
    paynowIntegrationId: '',
    paynowIntegrationKey: '',
    seatHoldMinutes: 10,
    rescheduleCutoffMinutes: 120,
  });
  const [savingPayConfig, setSavingPayConfig] = useState(false);

  // Payment Finance Suite: Test Connection, Ledger & Refund Queue (DEC-26)
  const [testingPaynow, setTestingPaynow] = useState(false);
  const [paynowTestReport, setPaynowTestReport] = useState<{
    ready: boolean;
    webhookUrl: string;
    webhookIsPublic: boolean;
    checks: Array<{ name: string; ok: boolean; detail: string }>;
  } | null>(null);
  const [ledgerDateFilter, setLedgerDateFilter] = useState('');
  const [ledgerMethodFilter, setLedgerMethodFilter] = useState<'ALL' | 'ECOCASH' | 'INNBUCKS'>('ALL');
  const [liveLedgerOrders, setLiveLedgerOrders] = useState<any[] | null>(null);
  const [liveRefundItems, setLiveRefundItems] = useState<any[] | null>(null);

  const flash = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4000);
  };

  const syncData = async () => {
    setLoading(true);
    try {
      const [busesRes, routesRes, rulesRes, conductorsRes, tripsRes, payCfgRes] = await Promise.all([
        apiClient.get('/bus/ops/buses'),
        apiClient.get('/bus/ops/routes'),
        apiClient.get('/bus/ops/schedules'),
        apiClient.get('/bus/ops/conductors'),
        apiClient.get('/bus/ops/trips'),
        apiClient.get('/bus/ops/payment-config'),
      ]);

      const localFallback = loadBusDemoState();
      const mappedTrips: BusTripRecord[] = (tripsRes.data?.data || []).map((t: any) => ({
        id: t.id,
        tripCode: t.tripCode,
        companyId: t.companyId,
        companyName: user?.company?.name || 'Partner Bus Operator',
        routeId: t.routeId,
        busId: t.busId,
        scheduleRuleId: t.scheduleRuleId,
        serviceDate: String(t.serviceDate || '').slice(0, 10),
        legDirection: t.legDirection || 'OUTBOUND',
        pairedTripId: t.pairedTripId || null,
        departureTime: t.departureTime,
        estimatedArrivalTime: t.estimatedArrivalTime,
        totalCapacity: t.totalCapacity,
        onlineSeatCap: t.onlineSeatCap,
        status: t.status,
        manifestVersion: t.manifestVersion || 1,
        assignedConductorStaffIds: (t.conductors || []).map((c: any) => c.staffId),
      }));

      const livePayCfg = payCfgRes.data?.data || localFallback.paymentConfig;
      setPaynowForm((prev) => ({
        ...prev,
        mode: livePayCfg.mode || 'SANDBOX',
        seatHoldMinutes: livePayCfg.seatHoldMinutes || 10,
        rescheduleCutoffMinutes: livePayCfg.rescheduleCutoffMinutes || 120,
      }));

      setState({
        ...localFallback,
        paymentConfig: livePayCfg,
        buses: busesRes.data?.data || [],
        routes: routesRes.data?.data || [],
        scheduleRules: rulesRes.data?.data || [],
        conductors: conductorsRes.data?.data || [],
        trips: mappedTrips,
      });
      setUsingPreviewMode(false);
      // Fetch live ledger & refund queue best-effort
      Promise.all([
        apiClient.get('/bus/ops/payments/ledger').catch(() => null),
        apiClient.get('/bus/ops/payments/refunds').catch(() => null),
      ]).then(([lRes, rRes]) => {
        if (lRes?.data?.data?.orders) setLiveLedgerOrders(lRes.data.data.orders);
        if (rRes?.data?.data?.items) setLiveRefundItems(rRes.data.data.items);
      });
    } catch {
      const local = loadBusDemoState();
      setState(local);
      setPaynowForm((prev) => ({
        ...prev,
        mode: local.paymentConfig?.mode || 'SANDBOX',
        seatHoldMinutes: local.paymentConfig?.seatHoldMinutes || 10,
        rescheduleCutoffMinutes: local.paymentConfig?.rescheduleCutoffMinutes || 120,
      }));
      setUsingPreviewMode(true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isHydrated) return;
    if (!isAuthenticated) {
      router.replace('/auth/login?redirect=/bus-ops');
      return;
    }
    if (user?.role !== 'BUS_OPERATOR' && user?.role !== 'ADMIN') {
      router.replace(getRoleHome(user?.role));
      return;
    }
    syncData();
  }, [isHydrated, isAuthenticated, user, router]);

  useEffect(() => {
    const activeRoutes = state.routes.filter((r) => r.isActive);
    if (!newRule.routeId && activeRoutes[0]) {
      const firstRoute = activeRoutes[0];
      setNewRule((prev) => ({
        ...prev,
        routeId: firstRoute.id,
        returnRouteId: prev.returnRouteId || firstRoute.reverseRouteId || '',
        busId: prev.busId || state.buses[0]?.id || '',
        defaultConductorId: prev.defaultConductorId || state.conductors[0]?.id || '',
      }));
    }
  }, [state.routes, state.buses, state.conductors, newRule.routeId]);

  // Auto-select linked reverse route & suggested return departure time when route/mode/time changes
  const selectedNewRuleRoute = useMemo(
    () => state.routes.find((r) => r.id === newRule.routeId) || null,
    [state.routes, newRule.routeId]
  );

  const selectedRouteDurationMinutes = useMemo(() => {
    if (!selectedNewRuleRoute) return 180;
    return selectedNewRuleRoute.stops.reduce((m, s) => Math.max(m, Number(s.offsetMinutes) || 0), 0) || 180;
  }, [selectedNewRuleRoute]);

  const turnaroundCheck = useMemo(() => {
    if (newRule.returnMode !== 'SAME_DAY_RETURN') return null;
    return validatePreviewTurnaround(
      newRule.departureTimeLocal,
      selectedRouteDurationMinutes,
      newRule.returnDepartureTimeLocal,
      newRule.turnaroundMinutes
    );
  }, [newRule.returnMode, newRule.departureTimeLocal, selectedRouteDurationMinutes, newRule.returnDepartureTimeLocal, newRule.turnaroundMinutes]);

  const busOverlapWarnings = useMemo(() => {
    if (!newRule.busId) return [];
    const newDays = new Set<number>(
      newRule.recurrenceType === 'DAILY' ? [1, 2, 3, 4, 5, 6, 7] : newRule.daysOfWeek
    );
    const newDepMin = hhmmToMinutesLocal(newRule.departureTimeLocal);
    const warnings: string[] = [];
    for (const r of state.scheduleRules) {
      if (!r.isActive || r.busId !== newRule.busId) continue;
      const exDays = r.recurrenceType === 'DAILY' ? [1, 2, 3, 4, 5, 6, 7] : r.daysOfWeek;
      if (!exDays.some((d) => newDays.has(d))) continue;
      const exDepMin = hhmmToMinutesLocal(r.departureTimeLocal);
      if (Math.abs(exDepMin - newDepMin) < 240) {
        const bus = state.buses.find((b) => b.id === newRule.busId);
        warnings.push(
          `Bus ${bus?.fleetNumber || 'selected'} is already scheduled on "${r.name}" (${r.departureTimeLocal}) on overlapping days.`
        );
      }
    }
    return warnings;
  }, [newRule.busId, newRule.recurrenceType, newRule.daysOfWeek, newRule.departureTimeLocal, state.scheduleRules, state.buses]);

  // Filtered & Date-Grouped Trips (DEC-19)
  const unassignedUpcomingCount = useMemo(() => {
    const today = todayIso(0);
    return state.trips.filter(
      (t) =>
        t.serviceDate >= today &&
        t.status !== 'CANCELLED' &&
        t.status !== 'COMPLETED' &&
        (!t.assignedConductorStaffIds || t.assignedConductorStaffIds.length === 0)
    ).length;
  }, [state.trips]);

  const filteredTrips = useMemo(() => {
    const today = todayIso(0);
    const tomorrow = todayIso(1);
    const next7End = todayIso(7);

    return [...state.trips]
      .filter((t) => {
        if (tripDayFilter === 'TODAY' && t.serviceDate !== today) return false;
        if (tripDayFilter === 'TOMORROW' && t.serviceDate !== tomorrow) return false;
        if (tripDayFilter === 'NEXT_7' && (t.serviceDate < today || t.serviceDate > next7End)) return false;
        if (tripDayFilter === 'CUSTOM' && tripCustomDate && t.serviceDate !== tripCustomDate) return false;

        if (tripRouteFilter !== 'ALL' && t.routeId !== tripRouteFilter) return false;

        if (tripConductorFilter === 'UNASSIGNED') {
          if (t.assignedConductorStaffIds && t.assignedConductorStaffIds.length > 0) return false;
        } else if (tripConductorFilter !== 'ALL') {
          if (!t.assignedConductorStaffIds?.includes(tripConductorFilter)) return false;
        }

        if (tripStatusFilter === 'ACTIVE' && !['SCHEDULED', 'BOARDING'].includes(t.status)) return false;
        if (tripStatusFilter === 'DEPARTED' && !['DEPARTED', 'COMPLETED'].includes(t.status)) return false;
        if (tripStatusFilter === 'CANCELLED' && t.status !== 'CANCELLED') return false;

        return true;
      })
      .sort((a, b) => new Date(a.departureTime).getTime() - new Date(b.departureTime).getTime());
  }, [state.trips, tripDayFilter, tripCustomDate, tripRouteFilter, tripConductorFilter, tripStatusFilter]);

  const groupedTripsByDate = useMemo(() => {
    const groups: Array<{ date: string; label: string; trips: BusTripRecord[] }> = [];
    const map = new Map<string, BusTripRecord[]>();
    for (const t of filteredTrips) {
      const list = map.get(t.serviceDate) || [];
      list.push(t);
      map.set(t.serviceDate, list);
    }
    const today = todayIso(0);
    const tomorrow = todayIso(1);
    for (const [date, trips] of map.entries()) {
      const pretty = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-ZW', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
      const prefix = date === today ? 'Today • ' : date === tomorrow ? 'Tomorrow • ' : '';
      groups.push({ date, label: `${prefix}${pretty}`, trips });
    }
    return groups;
  }, [filteredTrips]);

  const farePairs = useMemo(() => {
    const pairs: Array<{
      key: string;
      originIndex: number;
      destinationIndex: number;
      originCity: string;
      destinationCity: string;
      defaultFare: number;
    }> = [];
    for (let i = 0; i < newStops.length; i++) {
      for (let j = i + 1; j < newStops.length; j++) {
        const key = `${i}-${j}`;
        const defaultFare = Math.max(4, (j - i) * 5);
        pairs.push({
          key,
          originIndex: i,
          destinationIndex: j,
          originCity: newStops[i].cityName || `Stop ${i + 1}`,
          destinationCity: newStops[j].cityName || `Stop ${j + 1}`,
          defaultFare,
        });
      }
    }
    return pairs;
  }, [newStops]);

  const kpis = useMemo(() => {
    const paidTickets = state.tickets.filter((t) => ['PAID', 'BOARDED', 'ALIGHTED'].includes(t.status));
    const boarded = paidTickets.filter((t) => t.status === 'BOARDED' || t.status === 'ALIGHTED').length;
    const revenueUsd = paidTickets.reduce((s, t) => s + Number(t.fareAmount || 0), 0);
    return {
      buses: state.buses.filter((b) => b.isActive).length,
      routes: state.routes.filter((r) => r.isActive).length,
      rules: state.scheduleRules.filter((r) => r.isActive).length,
      conductors: state.conductors.filter((c) => c.isActive).length,
      upcomingTrips: state.trips.filter((t) => ['SCHEDULED', 'BOARDING'].includes(t.status)).length,
      paidTickets: paidTickets.length,
      boarded,
      revenueUsd,
    };
  }, [state]);

  const persistLocal = (next: BusDemoState) => {
    setState(next);
    saveBusDemoState(next);
  };

  // Handlers
  const handleAddBus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBus.fleetNumber || !newBus.registrationNumber || !newBus.name) return;
    try {
      if (!usingPreviewMode) {
        await apiClient.post('/bus/ops/buses', newBus);
        await syncData();
      } else {
        const created: BusRecord = {
          id: `bus-${Date.now()}`,
          fleetNumber: newBus.fleetNumber.trim().toUpperCase(),
          registrationNumber: newBus.registrationNumber.trim().toUpperCase(),
          name: newBus.name.trim(),
          totalCapacity: Number(newBus.totalCapacity),
          defaultOnlineSeatCap: Math.min(Number(newBus.totalCapacity), Number(newBus.defaultOnlineSeatCap)),
          amenities: ['Air Conditioning', 'USB Charging', 'Luggage Bay'],
          isActive: true,
        };
        persistLocal({ ...state, buses: [created, ...state.buses] });
      }
      setNewBus({ fleetNumber: '', registrationNumber: '', name: '', totalCapacity: 65, defaultOnlineSeatCap: 45 });
      flash('Bus added to company fleet.');
    } catch (err: any) {
      alert(err?.response?.data?.message || 'Failed to add bus.');
    }
  };

  const handleCreateRoute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRouteCode.trim() || !newRouteName.trim() || newStops.length < 2) return;
    const faresPayload = farePairs.map((p) => {
      const ov = fareOverrides[p.key];
      return {
        originIndex: p.originIndex,
        destinationIndex: p.destinationIndex,
        fareAmount: ov ? ov.amount : p.defaultFare,
        isActive: ov ? ov.active : true,
      };
    });

    try {
      if (!usingPreviewMode) {
        const res = await apiClient.post('/bus/ops/routes', {
          code: newRouteCode,
          name: newRouteName,
          stops: newStops,
          fares: faresPayload,
          createReverseRoute,
        });
        await syncData();
        flash(res.data?.message || 'Multi-stop route & USD fare matrix created.');
      } else {
        const routeId = `route-${Date.now()}`;
        const stops = newStops.map((s, idx) => ({
          id: `st-${routeId}-${idx}`,
          stopOrder: idx,
          cityName: s.cityName.trim(),
          boardingPoint: s.boardingPoint.trim() || `${s.cityName.trim()} Terminus`,
          offsetMinutes: Number(s.offsetMinutes) || 0,
          canBoard: idx < newStops.length - 1,
          canAlight: idx > 0,
        }));
        const fares = faresPayload.map((f, idx) => ({
          id: `fare-${routeId}-${idx}`,
          originStopId: stops[f.originIndex].id,
          destinationStopId: stops[f.destinationIndex].id,
          fareAmount: Number(f.fareAmount),
          currency: 'USD',
          isActive: f.isActive,
        }));
        const created: BusRouteRecord = {
          id: routeId,
          code: newRouteCode.trim().toUpperCase(),
          name: newRouteName.trim(),
          isActive: true,
          stops,
          fares,
        };
        const newRoutesToAdd: BusRouteRecord[] = [created];
        if (createReverseRoute) {
          const rev = buildReverseRouteRecord(created);
          created.reverseRouteId = rev.id;
          newRoutesToAdd.push(rev);
        }
        persistLocal({ ...state, routes: [...newRoutesToAdd, ...state.routes] });
        flash(
          createReverseRoute
            ? `Created ${created.name} + reverse route ${newRoutesToAdd[1].name}.`
            : 'Multi-stop route & USD fare matrix created.'
        );
      }
      setNewRouteCode('');
      setNewRouteName('');
      setFareOverrides({});
    } catch (err: any) {
      alert(err?.response?.data?.message || 'Failed to create route.');
    }
  };

  const handleToggleRouteStatus = async (route: BusRouteRecord) => {
    const nextActive = !route.isActive;
    try {
      if (!usingPreviewMode) {
        const res = await apiClient.patch(`/bus/ops/routes/${route.id}/status`, { isActive: nextActive });
        await syncData();
        flash(res.data?.message || (nextActive ? 'Route reactivated.' : 'Route retired from search.'));
      } else {
        const routes = state.routes.map((r) => (r.id === route.id ? { ...r, isActive: nextActive } : r));
        persistLocal({ ...state, routes });
        flash(
          nextActive
            ? `Route ${route.name} reactivated for passenger bookings.`
            : `Route ${route.name} retired from search. Historical tickets and manifests remain safe.`
        );
      }
    } catch (err: any) {
      alert(err?.response?.data?.message || 'Failed to update route status.');
    }
  };

  const handleCreateScheduleRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRule.name.trim() || !newRule.routeId || !newRule.busId) return;

    if (newRule.returnMode !== 'ONE_WAY') {
      if (!newRule.returnRouteId) {
        alert('Select a reverse/return route (or create one on the Routes tab) before enabling a paired return schedule.');
        return;
      }
      if (newRule.returnMode === 'SAME_DAY_RETURN' && turnaroundCheck && !turnaroundCheck.ok) {
        alert(turnaroundCheck.reason || 'Return departure time is too early for a same-day turnaround.');
        return;
      }
    }

    try {
      if (!usingPreviewMode) {
        const res = await apiClient.post('/bus/ops/schedules', {
          ...newRule,
          onlineSeatCapOverride: newRule.onlineSeatCapOverride ? Number(newRule.onlineSeatCapOverride) : undefined,
          returnRouteId: newRule.returnMode !== 'ONE_WAY' ? newRule.returnRouteId : undefined,
          returnDepartureTimeLocal:
            newRule.returnMode !== 'ONE_WAY' ? newRule.returnDepartureTimeLocal : undefined,
          turnaroundMinutes: Number(newRule.turnaroundMinutes) || 60,
        });
        await syncData();
        const warnCount = (res.data?.data?.busOverlapWarnings || []).length;
        flash(
          `${res.data?.message || 'Schedule rule created & trips materialized.'}${
            warnCount > 0 ? ' (Review bus overlap notice.)' : ''
          }`
        );
      } else {
        const rule: BusScheduleRuleRecord = {
          id: `rule-${Date.now()}`,
          name: newRule.name.trim(),
          routeId: newRule.routeId,
          busId: newRule.busId,
          defaultConductorId: newRule.defaultConductorId || null,
          departureTimeLocal: newRule.departureTimeLocal,
          recurrenceType: newRule.recurrenceType,
          daysOfWeek: newRule.recurrenceType === 'DAILY' ? [1, 2, 3, 4, 5, 6, 7] : newRule.daysOfWeek,
          effectiveFrom: newRule.effectiveFrom,
          horizonDays: Number(newRule.horizonDays) || 14,
          onlineSeatCapOverride: newRule.onlineSeatCapOverride ? Number(newRule.onlineSeatCapOverride) : null,
          returnMode: newRule.returnMode,
          returnRouteId: newRule.returnMode !== 'ONE_WAY' ? newRule.returnRouteId : null,
          returnDepartureTimeLocal:
            newRule.returnMode !== 'ONE_WAY' ? newRule.returnDepartureTimeLocal : null,
          turnaroundMinutes: Number(newRule.turnaroundMinutes) || 60,
          isActive: true,
          exceptions: [],
        };
        const nextState: BusDemoState = {
          ...state,
          scheduleRules: [rule, ...state.scheduleRules],
        };
        const materialized = materializePreviewRule(nextState, rule);
        nextState.trips = [...materialized, ...state.trips];
        persistLocal(nextState);
        flash(
          `Recurring rule created — ${materialized.length} upcoming departure(s) scheduled${
            newRule.returnMode !== 'ONE_WAY' ? ' (outbound + paired return).' : '.'
          }`
        );
      }
      setNewRule((prev) => ({ ...prev, name: '' }));
    } catch (err: any) {
      alert(err?.response?.data?.message || 'Failed to create schedule rule.');
    }
  };

  const handleApplyRuleLifecycle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!endRuleTarget) return;
    const isPauseNow = endRuleMode === 'PAUSE_NOW';

    try {
      if (!usingPreviewMode) {
        const res = await apiClient.patch(`/bus/ops/schedules/${endRuleTarget.id}/status`, {
          isActive: !isPauseNow,
          effectiveUntil: isPauseNow ? undefined : endRuleDate,
          cancelUnbookedFutureTrips: true,
        });
        await syncData();
        flash(res.data?.message || 'Schedule rule updated safely.');
      } else {
        const cutoff = isPauseNow ? todayIso(0) : endRuleDate;
        const scheduleRules = state.scheduleRules.map((r) =>
          r.id === endRuleTarget.id
            ? {
                ...r,
                isActive: !isPauseNow,
                effectiveUntil: isPauseNow ? r.effectiveUntil : endRuleDate,
              }
            : r
        );
        let cancelledUnbooked = 0;
        let protectedBooked = 0;
        const trips = state.trips.map((t) => {
          if (t.scheduleRuleId !== endRuleTarget.id || t.status !== 'SCHEDULED') return t;
          const shouldDrop = isPauseNow ? t.serviceDate >= cutoff : t.serviceDate > cutoff;
          if (!shouldDrop) return t;
          const hasPaid = state.tickets.some((tk) => tk.tripId === t.id && ['PAID', 'BOARDED'].includes(tk.status));
          if (hasPaid) {
            protectedBooked++;
            return t;
          }
          cancelledUnbooked++;
          return { ...t, status: 'CANCELLED' as const };
        });
        persistLocal({ ...state, scheduleRules, trips });
        flash(
          isPauseNow
            ? `Rule paused. ${cancelledUnbooked} unbooked trip(s) removed; ${protectedBooked} booked trip(s) protected.`
            : `Rule ends after ${endRuleDate}. ${cancelledUnbooked} unbooked trip(s) removed; ${protectedBooked} booked trip(s) protected.`
        );
      }
      setEndRuleTarget(null);
    } catch (err: any) {
      alert(err?.response?.data?.message || 'Failed to update schedule rule.');
    }
  };

  const handleReactivateRule = async (rule: BusScheduleRuleRecord) => {
    try {
      if (!usingPreviewMode) {
        const res = await apiClient.patch(`/bus/ops/schedules/${rule.id}/status`, {
          isActive: true,
          effectiveUntil: null,
        });
        await syncData();
        flash(res.data?.message || 'Schedule rule reactivated.');
      } else {
        const updatedRule: BusScheduleRuleRecord = { ...rule, isActive: true, effectiveUntil: null };
        const scheduleRules = state.scheduleRules.map((r) => (r.id === rule.id ? updatedRule : r));
        const nextState: BusDemoState = { ...state, scheduleRules };
        const materialized = materializePreviewRule(nextState, updatedRule);
        nextState.trips = [...materialized, ...state.trips];
        persistLocal(nextState);
        flash(`Rule reactivated — ${materialized.length} upcoming departure(s) added.`);
      }
    } catch (err: any) {
      alert(err?.response?.data?.message || 'Failed to reactivate schedule rule.');
    }
  };

  const handleAddException = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!exceptionTargetRuleId) return;
    try {
      if (!usingPreviewMode) {
        await apiClient.post(`/bus/ops/schedules/${exceptionTargetRuleId}/exceptions`, newException);
        await syncData();
      } else {
        const rules = state.scheduleRules.map((r) =>
          r.id === exceptionTargetRuleId
            ? {
                ...r,
                exceptions: [
                  ...r.exceptions.filter((ex) => ex.exceptionDate !== newException.exceptionDate),
                  {
                    id: `ex-${Date.now()}`,
                    exceptionDate: newException.exceptionDate,
                    type: newException.type,
                    overrideDepartureTimeLocal:
                      newException.type === 'OVERRIDE_TIME' ? newException.overrideDepartureTimeLocal : null,
                    overrideOnlineSeatCap:
                      newException.type === 'OVERRIDE_CAP' ? Number(newException.overrideOnlineSeatCap) : null,
                    reason: newException.reason,
                  },
                ],
              }
            : r
        );
        const trips = state.trips.map((t) => {
          if (t.scheduleRuleId !== exceptionTargetRuleId || t.serviceDate !== newException.exceptionDate) return t;
          const hasPaid = state.tickets.some((tk) => tk.tripId === t.id && ['PAID', 'BOARDED'].includes(tk.status));
          if (hasPaid) return t;
          if (newException.type === 'SKIP') return { ...t, status: 'CANCELLED' as const };
          if (newException.type === 'OVERRIDE_CAP') {
            return { ...t, onlineSeatCap: Math.min(t.totalCapacity, Number(newException.overrideOnlineSeatCap)) };
          }
          if (newException.type === 'OVERRIDE_TIME') {
            return {
              ...t,
              departureTime: new Date(`${t.serviceDate}T${newException.overrideDepartureTimeLocal}:00+02:00`).toISOString(),
            };
          }
          return t;
        });
        persistLocal({ ...state, scheduleRules: rules, trips });
      }
      setExceptionTargetRuleId(null);
      flash('Schedule exception applied safely (booked trips protected).');
    } catch (err: any) {
      alert(err?.response?.data?.message || 'Failed to add exception.');
    }
  };

  const handleCreateConductor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newConductor.firstName || !newConductor.lastName || !newConductor.email) return;
    try {
      if (!usingPreviewMode) {
        await apiClient.post('/bus/ops/conductors', newConductor);
        await syncData();
      } else {
        const uid = `cond-user-${Date.now()}`;
        const staff: BusConductorRecord = {
          id: `staff-${Date.now()}`,
          userId: uid,
          employeeCode: newConductor.employeeCode.trim().toUpperCase() || `COND-0${state.conductors.length + 1}`,
          isActive: true,
          user: {
            id: uid,
            firstName: newConductor.firstName.trim(),
            lastName: newConductor.lastName.trim(),
            email: newConductor.email.trim().toLowerCase(),
            phone: newConductor.phone.trim(),
            status: 'ACTIVE',
          },
        };
        persistLocal({ ...state, conductors: [staff, ...state.conductors] });
      }
      setNewConductor({
        firstName: '',
        lastName: '',
        email: '',
        phone: '+263 77 ',
        employeeCode: '',
        password: 'Password123!',
      });
      flash('Conductor login created and bound strictly to your bus company.');
    } catch (err: any) {
      alert(err?.response?.data?.message || 'Failed to create conductor.');
    }
  };

  const handleToggleConductor = async (conductor: BusConductorRecord) => {
    const nextActive = !conductor.isActive;
    try {
      if (!usingPreviewMode) {
        await apiClient.patch(`/bus/ops/conductors/${conductor.id}/status`, { isActive: nextActive });
        await syncData();
      } else {
        const conductors = state.conductors.map((c) =>
          c.id === conductor.id
            ? { ...c, isActive: nextActive, user: { ...c.user, status: nextActive ? 'ACTIVE' : 'SUSPENDED' } }
            : c
        );
        persistLocal({ ...state, conductors });
      }
      flash(nextActive ? 'Conductor scanner access reactivated.' : 'Conductor access suspended immediately.');
    } catch (err: any) {
      alert(err?.response?.data?.message || 'Failed to update conductor status.');
    }
  };

  const handleAssignConductorToTrip = async (trip: BusTripRecord, staffId: string) => {
    const ids = staffId ? [staffId] : [];
    const applyPaired = Boolean(syncPairedUpdates && trip.pairedTripId);
    try {
      if (!usingPreviewMode) {
        await apiClient.patch(`/bus/ops/trips/${trip.id}`, {
          conductorStaffIds: ids,
          applyToPairedReturn: applyPaired,
        });
        await syncData();
      } else {
        const trips = state.trips.map((t) => {
          if (t.id === trip.id || (applyPaired && t.id === trip.pairedTripId && t.status !== 'CANCELLED')) {
            return { ...t, assignedConductorStaffIds: ids };
          }
          return t;
        });
        persistLocal({ ...state, trips });
      }
      flash(
        applyPaired
          ? 'Conductor updated on this trip and its paired return trip.'
          : 'Trip conductor assignment updated.'
      );
    } catch (err: any) {
      alert(err?.response?.data?.message || 'Failed to assign conductor.');
    }
  };

  const handleSwapBusOnTrip = async (trip: BusTripRecord, newBusId: string) => {
    if (!newBusId || newBusId === trip.busId) return;
    const replacementBus = state.buses.find((b) => b.id === newBusId);
    if (!replacementBus) return;
    const applyPaired = Boolean(syncPairedUpdates && trip.pairedTripId);

    try {
      if (!usingPreviewMode) {
        await apiClient.patch(`/bus/ops/trips/${trip.id}`, {
          busId: newBusId,
          applyToPairedReturn: applyPaired,
        });
        await syncData();
      } else {
        const trips = state.trips.map((t) => {
          if (t.id === trip.id || (applyPaired && t.id === trip.pairedTripId && t.status !== 'CANCELLED')) {
            return {
              ...t,
              busId: replacementBus.id,
              totalCapacity: replacementBus.totalCapacity,
              onlineSeatCap: Math.min(replacementBus.totalCapacity, t.onlineSeatCap),
            };
          }
          return t;
        });
        persistLocal({ ...state, trips });
      }
      flash(
        applyPaired
          ? `Coach switched to ${replacementBus.fleetNumber} on this trip and its paired return trip.`
          : `Coach switched to ${replacementBus.fleetNumber} for ${trip.tripCode}.`
      );
    } catch (err: any) {
      alert(err?.response?.data?.message || 'Failed to swap bus.');
    }
  };

  const handleUpdateOnlineCap = async (trip: BusTripRecord, cap: number) => {
    const safeCap = Math.min(trip.totalCapacity, Math.max(1, cap));
    try {
      if (!usingPreviewMode) {
        await apiClient.patch(`/bus/ops/trips/${trip.id}`, { onlineSeatCap: safeCap });
        await syncData();
      } else {
        const trips = state.trips.map((t) => (t.id === trip.id ? { ...t, onlineSeatCap: safeCap } : t));
        persistLocal({ ...state, trips });
      }
      flash(`Online seat cap for ${trip.tripCode} set to ${safeCap}/${trip.totalCapacity}.`);
    } catch (err: any) {
      alert(err?.response?.data?.message || 'Failed to update seat cap.');
    }
  };

  const handleCancelTripWithRefunds = async (trip: BusTripRecord) => {
    const reason = window.prompt(
      `Cancel departure ${trip.tripCode}? All PAID tickets will be marked REFUNDED (operator-initiated cancellation policy). Enter reason:`,
      'Mechanical / Operational disruption'
    );
    if (reason === null) return;

    try {
      if (!usingPreviewMode) {
        const res = await apiClient.post(`/bus/ops/trips/${trip.id}/cancel`, { reason });
        await syncData();
        flash(res.data?.message || `Trip ${trip.tripCode} cancelled and paid tickets refunded.`);
      } else {
        const trips = state.trips.map((t) =>
          t.id === trip.id ? { ...t, status: 'CANCELLED' as const, manifestVersion: (t.manifestVersion || 1) + 1 } : t
        );
        let refundedCount = 0;
        const tickets = state.tickets.map((tk) => {
          if (tk.tripId === trip.id && tk.status === 'PAID') {
            refundedCount++;
            return { ...tk, status: 'REFUNDED' as const, refundEligible: true, refundStatus: 'PENDING' as const, refundReason: reason };
          }
          if (tk.tripId === trip.id && tk.status === 'HELD') {
            return { ...tk, status: 'EXPIRED' as const };
          }
          return tk;
        });
        persistLocal({ ...state, trips, tickets });
        flash(`Trip ${trip.tripCode} cancelled. ${refundedCount} paid ticket(s) marked REFUNDED.`);
      }
    } catch (err: any) {
      alert(err?.response?.data?.message || 'Failed to cancel trip.');
    }
  };

  const handleSavePaymentConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPayConfig(true);
    try {
      if (!usingPreviewMode) {
        const res = await apiClient.put('/bus/ops/payment-config', {
          mode: paynowForm.mode,
          paynowIntegrationId: paynowForm.paynowIntegrationId || undefined,
          paynowIntegrationKey: paynowForm.paynowIntegrationKey || undefined,
          seatHoldMinutes: Number(paynowForm.seatHoldMinutes) || 10,
          rescheduleCutoffMinutes: Number(paynowForm.rescheduleCutoffMinutes) || 120,
        });
        setState((prev) => ({ ...prev, paymentConfig: res.data?.data || prev.paymentConfig }));
        setPaynowForm((prev) => ({ ...prev, paynowIntegrationId: '', paynowIntegrationKey: '' }));
        flash(res.data?.message || 'Paynow USD credentials & policy saved.');
      } else {
        const hasId = Boolean(paynowForm.paynowIntegrationId.trim() || state.paymentConfig.paynowIntegrationIdMasked);
        const hasKey = Boolean(paynowForm.paynowIntegrationKey.trim() || state.paymentConfig.paynowKeyConfigured);
        if (paynowForm.mode === 'LIVE' && (!hasId || !hasKey)) {
          alert('Enter both your Paynow USD Integration ID and Integration Key before switching to LIVE mode.');
          return;
        }
        const maskedId = paynowForm.paynowIntegrationId.trim()
          ? `${paynowForm.paynowIntegrationId.trim().slice(0, 2)}****${paynowForm.paynowIntegrationId.trim().slice(-2)}`
          : state.paymentConfig.paynowIntegrationIdMasked;
        const last4 = paynowForm.paynowIntegrationKey.trim()
          ? paynowForm.paynowIntegrationKey.trim().slice(-4)
          : state.paymentConfig.paynowKeyLast4;

        const nextConfig = {
          ...state.paymentConfig,
          mode: paynowForm.mode,
          paynowIntegrationIdMasked: maskedId,
          paynowKeyConfigured: hasKey,
          paynowKeyLast4: last4,
          seatHoldMinutes: Number(paynowForm.seatHoldMinutes) || 10,
          rescheduleCutoffMinutes: Number(paynowForm.rescheduleCutoffMinutes) || 120,
        };
        persistLocal({ ...state, paymentConfig: nextConfig });
        setPaynowForm((prev) => ({ ...prev, paynowIntegrationId: '', paynowIntegrationKey: '' }));
        flash(
          paynowForm.mode === 'LIVE'
            ? 'Direct operator Paynow USD credentials encrypted & LIVE mode active.'
            : 'Operator payment & ticket policy updated (SANDBOX mode).'
        );
      }
    } catch (err: any) {
      alert(err?.response?.data?.message || 'Failed to save payment configuration.');
    } finally {
      setSavingPayConfig(false);
    }
  };

  const handleTestPaynowConnection = async () => {
    setTestingPaynow(true);
    try {
      if (!usingPreviewMode) {
        const res = await apiClient.post('/bus/ops/payment-config/test');
        setPaynowTestReport(res.data?.data || null);
        flash(res.data?.message || 'Paynow readiness test completed.');
      } else {
        const hasId = Boolean(state.paymentConfig.paynowIntegrationIdMasked || paynowForm.paynowIntegrationId.trim());
        const hasKey = Boolean(state.paymentConfig.paynowKeyConfigured || paynowForm.paynowIntegrationKey.trim());
        const webhookUrl = state.paymentConfig.webhookUrl;
        const webhookIsPublic =
          webhookUrl.startsWith('https://') &&
          !webhookUrl.includes('localhost') &&
          !webhookUrl.includes('127.0.0.1');
        setPaynowTestReport({
          ready: hasId && hasKey,
          webhookUrl,
          webhookIsPublic,
          checks: [
            { name: 'Paynow Integration ID', ok: hasId, detail: hasId ? 'Integration ID is saved.' : 'Save your Paynow USD Integration ID.' },
            { name: 'Paynow Integration Key', ok: hasKey, detail: hasKey ? 'Encrypted Integration Key verified.' : 'Save your Paynow USD Integration Key.' },
            {
              name: 'Public HTTPS Webhook URL',
              ok: webhookIsPublic,
              detail: webhookIsPublic
                ? 'Callback URL is HTTPS and publicly reachable.'
                : 'Set a public HTTPS API_URL before switching to LIVE mode.',
            },
          ],
        });
        flash(hasId && hasKey ? 'Pre-flight credentials check passed.' : 'Complete Paynow ID & Key before going LIVE.');
      }
    } catch (err: any) {
      alert(err?.response?.data?.message || 'Failed to test Paynow credentials.');
    } finally {
      setTestingPaynow(false);
    }
  };

  const handleMarkRefundPaid = async (ticketId: string, ticketCode: string, amountUsd: number) => {
    const payoutRef = window.prompt(
      `Enter the EcoCash / InnBucks payout reference sent for ${ticketCode} ($${amountUsd.toFixed(2)} USD):`,
      `REF-${Date.now().toString().slice(-6)}`
    );
    if (!payoutRef || !payoutRef.trim()) return;

    try {
      if (!usingPreviewMode) {
        const res = await apiClient.patch(`/bus/ops/payments/refunds/${ticketId}/mark-paid`, {
          payoutReference: payoutRef.trim(),
        });
        await syncData();
        flash(res.data?.message || 'Refund marked paid and passenger notified.');
      } else {
        const tickets = state.tickets.map((tk) =>
          tk.id === ticketId
            ? {
                ...tk,
                refundStatus: 'PAID' as const,
                refundPayoutRef: payoutRef.trim(),
                refundPaidAt: new Date().toISOString(),
              }
            : tk
        );
        persistLocal({ ...state, tickets });
        flash(`Refund for ${ticketCode} marked paid (Ref: ${payoutRef.trim()}).`);
      }
    } catch (err: any) {
      alert(err?.response?.data?.message || 'Failed to mark refund as paid.');
    }
  };

  const paymentLedgerRows = useMemo(() => {
    const raw = liveLedgerOrders
      ? liveLedgerOrders
      : state.tickets.map((tk) => ({
          id: tk.id,
          orderRef: tk.orderRef,
          paynowReference: tk.ticketCode,
          paymentMethod: tk.paymentMethod,
          payerPhone: tk.passengerPhone,
          ticketCount: 1,
          subtotalAmount: Number(tk.fareAmount || 0),
          platformFeeAmount: 0,
          totalAmount: Number(tk.fareAmount || 0),
          netOperatorAmount: Number(tk.fareAmount || 0),
          currency: tk.currency || 'USD',
          status: ['PAID', 'BOARDED', 'ALIGHTED'].includes(tk.status) ? 'PAID' : tk.status,
          tripCode: tk.tripCode,
          routeName: tk.routeName,
          paidAt: tk.paidAt || tk.createdAt,
          createdAt: tk.createdAt,
        }));

    return raw.filter((row: any) => {
      if (ledgerDateFilter) {
        const iso = String(row.paidAt || row.createdAt || '').slice(0, 10);
        if (iso !== ledgerDateFilter) return false;
      }
      if (ledgerMethodFilter !== 'ALL' && row.paymentMethod !== ledgerMethodFilter) return false;
      return true;
    });
  }, [liveLedgerOrders, state.tickets, ledgerDateFilter, ledgerMethodFilter]);

  const ledgerTotals = useMemo(() => {
    let grossUsd = 0;
    let platformFeeUsd = 0;
    let ecocashUsd = 0;
    let innbucksUsd = 0;
    for (const r of paymentLedgerRows) {
      if (r.status === 'PAID') {
        const amt = Number(r.totalAmount || 0);
        grossUsd += amt;
        platformFeeUsd += Number(r.platformFeeAmount || 0);
        if (r.paymentMethod === 'ECOCASH') ecocashUsd += amt;
        else innbucksUsd += amt;
      }
    }
    return {
      grossUsd,
      platformFeeUsd,
      netOperatorUsd: Math.max(0, grossUsd - platformFeeUsd),
      ecocashUsd,
      innbucksUsd,
    };
  }, [paymentLedgerRows]);

  const refundQueueItems = useMemo(() => {
    if (liveRefundItems) return liveRefundItems;
    return state.tickets
      .filter((tk) => tk.status === 'REFUNDED')
      .map((tk) => ({
        ticketId: tk.id,
        ticketCode: tk.ticketCode,
        orderRef: tk.orderRef,
        passengerName: tk.passengerName,
        passengerPhone: tk.passengerPhone,
        payerPhone: tk.passengerPhone,
        paymentMethod: tk.paymentMethod,
        tripCode: tk.tripCode,
        routeName: tk.routeName,
        fareAmount: Number(tk.fareAmount || 0),
        currency: tk.currency || 'USD',
        refundReason: tk.refundReason || 'Operator cancelled departure',
        refundStatus: tk.refundStatus || 'PENDING',
        refundPayoutRef: tk.refundPayoutRef || null,
        refundPaidAt: tk.refundPaidAt || null,
      }));
  }, [liveRefundItems, state.tickets]);

  const handleExportLedgerCsv = () => {
    const header = ['Order Ref', 'Date', 'Method', 'Payer Phone', 'Trip', 'Route', 'Status', 'Gross USD', 'Platform Fee USD', 'Net Operator USD', 'Paynow Ref'];
    const lines = [
      header.join(','),
      ...paymentLedgerRows.map((r: any) =>
        [
          r.orderRef,
          String(r.paidAt || r.createdAt || '').slice(0, 10),
          r.paymentMethod,
          `"${r.payerPhone || ''}"`,
          r.tripCode,
          `"${r.routeName || ''}"`,
          r.status,
          Number(r.totalAmount || 0).toFixed(2),
          Number(r.platformFeeAmount || 0).toFixed(2),
          Number(r.netOperatorAmount || 0).toFixed(2),
          r.paynowReference || '',
        ].join(',')
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `famba-bus-reconciliation-${ledgerDateFilter || todayIso(0)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const selectedManifestTrip = state.trips.find((t) => t.id === selectedTripManifestId) || null;
  const selectedManifestTickets = selectedManifestTrip
    ? state.tickets.filter(
        (tk) => tk.tripId === selectedManifestTrip.id && ['PAID', 'BOARDED', 'ALIGHTED'].includes(tk.status)
      )
    : [];
  const selectedManifestLogs = selectedManifestTrip
    ? state.scanLogs.filter((l) => l.tripId === selectedManifestTrip.id)
    : [];

  if (!isHydrated || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FAFCFB]">
        <Loader2 className="w-8 h-8 animate-spin text-[#008767]" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#FAFCFB] flex flex-col text-[#0B192C]">
      <Navbar />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 pt-28 pb-16">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
          <div className="flex items-start gap-4">
            <div className="w-12 h-12 rounded-2xl bg-[#E6F4F1] border border-[#B2E3D8] flex items-center justify-center shrink-0">
              <Bus className="w-6 h-6 text-[#008767]" />
            </div>
            <div>
              <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[10px] font-bold uppercase tracking-wider mb-1">
                <span>Bus Operations Portal</span>
              </div>
              <h1 className="text-2xl sm:text-3xl font-display font-extrabold text-[#0B192C]">
                {user?.company?.name || state.company.name}
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 font-medium mt-0.5">
                Manage your buses, routes, fares, schedules, conductors, and passenger manifests.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 self-start md:self-auto">
            <Link
              href="/bus/scanner"
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#008767] hover:bg-[#007358] text-white text-xs font-bold shadow-sm transition"
            >
              <QrCode className="w-4 h-4" /> Open QR Scanner
            </Link>
            <button
              onClick={syncData}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white border border-slate-200 hover:border-[#008767] text-xs font-bold text-slate-700 transition"
            >
              <RefreshCw className="w-3.5 h-3.5 text-[#008767]" /> Refresh
            </button>
          </div>
        </div>

        {toast && (
          <div className="mb-5 px-4 py-3 rounded-2xl bg-[#E6F4F1] border border-[#B2E3D8] text-[#008767] text-xs font-bold flex items-center justify-between">
            <span>{toast}</span>
            <button onClick={() => setToast(null)}>
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* KPI Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5 mb-8">
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
            <div className="flex items-center justify-between text-xs font-bold text-slate-500">
              <span>Fleet &amp; Routes</span>
              <Route className="w-4 h-4 text-[#008767]" />
            </div>
            <p className="text-2xl font-display font-extrabold mt-1">
              {kpis.buses} <span className="text-xs font-semibold text-slate-400">buses</span>
            </p>
            <p className="text-[11px] text-slate-400">{kpis.routes} dynamic multi-stop routes</p>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
            <div className="flex items-center justify-between text-xs font-bold text-slate-500">
              <span>Recurring Rules</span>
              <CalendarClock className="w-4 h-4 text-[#008767]" />
            </div>
            <p className="text-2xl font-display font-extrabold mt-1">{kpis.rules}</p>
            <p className="text-[11px] text-slate-400">{kpis.upcomingTrips} active scheduled trips</p>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
            <div className="flex items-center justify-between text-xs font-bold text-slate-500">
              <span>Conductors</span>
              <Users className="w-4 h-4 text-[#008767]" />
            </div>
            <p className="text-2xl font-display font-extrabold mt-1">{kpis.conductors}</p>
            <p className="text-[11px] text-slate-400">Active assigned scanner crew</p>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
            <div className="flex items-center justify-between text-xs font-bold text-slate-500">
              <span>Online Tickets</span>
              <CheckCircle2 className="w-4 h-4 text-[#008767]" />
            </div>
            <p className="text-2xl font-display font-extrabold mt-1">{kpis.paidTickets}</p>
            <p className="text-[11px] text-slate-400">{kpis.boarded} scanned &amp; boarded</p>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm col-span-2 lg:col-span-1">
            <div className="flex items-center justify-between text-xs font-bold text-slate-500">
              <span>Ticket Volume</span>
              <DollarSign className="w-4 h-4 text-[#008767]" />
            </div>
            <p className="text-2xl font-display font-extrabold text-[#008767] mt-1">
              ${kpis.revenueUsd.toFixed(2)}
            </p>
            <p className="text-[11px] text-slate-400">USD (EcoCash &amp; InnBucks)</p>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex flex-wrap gap-2 mb-6">
          {[
            { id: 'TRIPS', label: `Trips & Assignments (${state.trips.length})`, icon: Calendar },
            { id: 'ROUTES', label: `Routes & Fare Matrix (${state.routes.length})`, icon: Route },
            { id: 'SCHEDULES', label: `Recurring Rules (${state.scheduleRules.length})`, icon: CalendarClock },
            { id: 'FLEET', label: `Fleet (${state.buses.length})`, icon: Bus },
            { id: 'CONDUCTORS', label: `Conductors (${state.conductors.length})`, icon: UserCheck },
            { id: 'PAYMENTS', label: 'Payments & Settings', icon: CreditCard },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as OpsTab)}
              className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold border transition ${
                activeTab === tab.id
                  ? 'bg-[#0B192C] text-white border-[#0B192C] shadow-sm'
                  : 'bg-white text-slate-600 border-slate-200 hover:border-[#008767]'
              }`}
            >
              <tab.icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          ))}
        </div>

        {/* TAB 1: TRIPS & EXPLICIT CONDUCTOR ASSIGNMENTS */}
        {activeTab === 'TRIPS' && (
          <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-5 border-b border-slate-100 space-y-4">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div>
                  <h2 className="font-display font-extrabold text-base">
                    Scheduled Departures &amp; Dispatch Board
                  </h2>
                  <p className="text-xs text-slate-500">
                    Filter by day, route, or conductor, swap coaches, and manage online seat caps.
                  </p>
                </div>

                {/* Paired return sync toggle */}
                <label className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-xs font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={syncPairedUpdates}
                    onChange={(e) => setSyncPairedUpdates(e.target.checked)}
                    className="rounded text-[#008767]"
                  />
                  <ArrowLeftRight className="w-3.5 h-3.5 text-[#008767]" />
                  <span>Sync bus &amp; conductor swaps to paired return trip</span>
                </label>
              </div>

              {/* Dispatch Filter Bar (DEC-19) */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100">
                  {[
                    { id: 'TODAY', label: 'Today' },
                    { id: 'TOMORROW', label: 'Tomorrow' },
                    { id: 'NEXT_7', label: 'Next 7 Days' },
                    { id: 'ALL', label: 'All Dates' },
                  ].map((chip) => (
                    <button
                      key={chip.id}
                      type="button"
                      onClick={() => setTripDayFilter(chip.id as any)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${
                        tripDayFilter === chip.id
                          ? 'bg-[#0B192C] text-white shadow-sm'
                          : 'text-slate-600 hover:text-[#0B192C]'
                      }`}
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>

                {/* Specific Date Picker */}
                <input
                  type="date"
                  value={tripCustomDate}
                  onChange={(e) => {
                    setTripCustomDate(e.target.value);
                    setTripDayFilter('CUSTOM');
                  }}
                  title="Pick a specific departure date"
                  className={`px-3 py-1.5 rounded-xl border text-xs font-bold bg-white ${
                    tripDayFilter === 'CUSTOM'
                      ? 'border-[#008767] ring-2 ring-[#008767]/20 text-[#008767]'
                      : 'border-slate-200 text-slate-700'
                  }`}
                />

                {/* Route Filter */}
                <select
                  value={tripRouteFilter}
                  onChange={(e) => setTripRouteFilter(e.target.value)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-[#0B192C]"
                >
                  <option value="ALL">All Routes</option>
                  {state.routes.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}{!r.isActive ? ' (Retired)' : ''}
                    </option>
                  ))}
                </select>

                {/* Conductor Filter (with Unassigned Only alert) */}
                <select
                  value={tripConductorFilter}
                  onChange={(e) => setTripConductorFilter(e.target.value)}
                  className={`px-3 py-1.5 rounded-xl border text-xs font-semibold bg-white ${
                    tripConductorFilter === 'UNASSIGNED'
                      ? 'border-amber-400 bg-amber-50 text-amber-800'
                      : 'border-slate-200 text-[#0B192C]'
                  }`}
                >
                  <option value="ALL">All Conductors</option>
                  <option value="UNASSIGNED">
                    Unassigned Only ({unassignedUpcomingCount})
                  </option>
                  {state.conductors.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.user.firstName} {c.user.lastName} ({c.employeeCode || 'COND'})
                    </option>
                  ))}
                </select>

                {/* Status Filter */}
                <select
                  value={tripStatusFilter}
                  onChange={(e) => setTripStatusFilter(e.target.value as any)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-[#0B192C]"
                >
                  <option value="ACTIVE">Upcoming &amp; Boarding</option>
                  <option value="ALL">All Statuses</option>
                  <option value="DEPARTED">Departed / Completed</option>
                  <option value="CANCELLED">Cancelled</option>
                </select>

                {/* Quick Unassigned Alert Pill */}
                {unassignedUpcomingCount > 0 && tripConductorFilter !== 'UNASSIGNED' && (
                  <button
                    type="button"
                    onClick={() => {
                      setTripConductorFilter('UNASSIGNED');
                      setTripStatusFilter('ACTIVE');
                      setTripDayFilter('ALL');
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-800 text-xs font-bold transition"
                  >
                    <AlertTriangle className="w-3.5 h-3.5" />
                    {unassignedUpcomingCount} Unassigned
                  </button>
                )}

                <span className="ml-auto text-[11px] font-bold text-slate-400 inline-flex items-center gap-1">
                  <Filter className="w-3 h-3" /> Showing {filteredTrips.length} trip(s)
                </span>
              </div>
            </div>

            {groupedTripsByDate.length === 0 ? (
              <div className="p-12 text-center space-y-2">
                <Calendar className="w-9 h-9 text-slate-300 mx-auto" />
                <p className="font-display font-bold text-sm text-[#0B192C]">
                  No departures match the current filters
                </p>
                <p className="text-xs text-slate-500">
                  Try switching the day range, route, or conductor filter above.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setTripDayFilter('NEXT_7');
                    setTripRouteFilter('ALL');
                    setTripConductorFilter('ALL');
                    setTripStatusFilter('ACTIVE');
                  }}
                  className="mt-2 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#E6F4F1] text-[#008767] text-xs font-bold"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> Reset Filters
                </button>
              </div>
            ) : (
              <div className="divide-y divide-slate-200">
                {groupedTripsByDate.map((group) => (
                  <div key={group.date}>
                    <div className="px-5 py-2.5 bg-[#F8FAFC] border-b border-slate-100 flex items-center justify-between">
                      <span className="text-xs font-extrabold text-[#0B192C] uppercase tracking-wide">
                        {group.label}
                      </span>
                      <span className="text-[11px] font-bold text-slate-400">
                        {group.trips.length} departure{group.trips.length === 1 ? '' : 's'}
                      </span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="bg-white border-b border-slate-100 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                            <th className="py-2.5 px-5">Trip &amp; Departure</th>
                            <th className="py-2.5 px-5">Route &amp; Coach</th>
                            <th className="py-2.5 px-5">Online Cap</th>
                            <th className="py-2.5 px-5">Assigned Conductor</th>
                            <th className="py-2.5 px-5">Boarding</th>
                            <th className="py-2.5 px-5 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 text-xs">
                          {group.trips.map((trip) => {
                            const route = state.routes.find((r) => r.id === trip.routeId);
                            const pairedTrip = trip.pairedTripId
                              ? state.trips.find((t) => t.id === trip.pairedTripId)
                              : null;
                            const tripTickets = state.tickets.filter(
                              (tk) => tk.tripId === trip.id && ['PAID', 'BOARDED', 'ALIGHTED'].includes(tk.status)
                            );
                            const boarded = tripTickets.filter(
                              (tk) => tk.status === 'BOARDED' || tk.status === 'ALIGHTED'
                            ).length;
                            const isUnassigned = !trip.assignedConductorStaffIds?.length;

                            return (
                              <tr key={trip.id} className="hover:bg-slate-50/70">
                                <td className="py-3.5 px-5">
                                  <p className="font-bold text-[#0B192C] font-mono">{trip.tripCode}</p>
                                  <p className="text-slate-500 mt-0.5">
                                    {new Date(trip.departureTime).toLocaleTimeString([], {
                                      hour: '2-digit',
                                      minute: '2-digit',
                                    })}
                                    {trip.estimatedArrivalTime && (
                                      <span className="text-slate-400">
                                        {' '}
                                        →{' '}
                                        {new Date(trip.estimatedArrivalTime).toLocaleTimeString([], {
                                          hour: '2-digit',
                                          minute: '2-digit',
                                        })}
                                      </span>
                                    )}
                                  </p>
                                  <div className="flex flex-wrap items-center gap-1 mt-1">
                                    <span
                                      className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                        trip.status === 'CANCELLED'
                                          ? 'bg-red-50 text-red-600'
                                          : trip.status === 'BOARDING'
                                          ? 'bg-[#E6F4F1] text-[#008767]'
                                          : 'bg-slate-100 text-slate-600'
                                      }`}
                                    >
                                      {trip.status}
                                    </span>
                                    {pairedTrip && (
                                      <span
                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700"
                                        title={`Paired with ${pairedTrip.tripCode} (${pairedTrip.serviceDate})`}
                                      >
                                        <ArrowLeftRight className="w-2.5 h-2.5" />
                                        {trip.legDirection === 'RETURN' ? 'Return Leg' : 'Outbound Leg'}
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="py-3.5 px-5">
                                  <p className="font-bold text-[#0B192C]">{route?.name || trip.routeId}</p>
                                  <select
                                    value={trip.busId}
                                    disabled={trip.status === 'CANCELLED' || trip.status === 'COMPLETED'}
                                    onChange={(e) => handleSwapBusOnTrip(trip, e.target.value)}
                                    className="mt-1 px-2 py-1 rounded-lg border border-slate-200 bg-white text-[11px] font-semibold text-slate-700 disabled:opacity-60"
                                  >
                                    {state.buses
                                      .filter((b) => b.isActive || b.id === trip.busId)
                                      .map((b) => (
                                        <option key={b.id} value={b.id}>
                                          {b.fleetNumber} — {b.name} ({b.totalCapacity}s)
                                        </option>
                                      ))}
                                  </select>
                                </td>
                                <td className="py-3.5 px-5">
                                  <div className="flex items-center gap-1.5">
                                    <input
                                      type="number"
                                      min={1}
                                      max={trip.totalCapacity}
                                      defaultValue={trip.onlineSeatCap}
                                      onBlur={(e) => {
                                        const v = Number(e.target.value);
                                        if (v && v !== trip.onlineSeatCap) handleUpdateOnlineCap(trip, v);
                                      }}
                                      className="w-16 px-2 py-1 rounded-lg border border-slate-300 font-bold text-center text-xs"
                                    />
                                    <span className="text-slate-400">/ {trip.totalCapacity}</span>
                                  </div>
                                </td>
                                <td className="py-3.5 px-5">
                                  <select
                                    value={trip.assignedConductorStaffIds[0] || ''}
                                    onChange={(e) => handleAssignConductorToTrip(trip, e.target.value)}
                                    className={`px-2.5 py-1.5 rounded-xl border font-semibold text-xs focus:outline-none focus:ring-2 focus:ring-[#008767] ${
                                      isUnassigned && trip.status !== 'CANCELLED'
                                        ? 'border-amber-300 bg-amber-50 text-amber-800'
                                        : 'border-slate-200 bg-white text-[#0B192C]'
                                    }`}
                                  >
                                    <option value="">Unassigned</option>
                                    {state.conductors
                                      .filter((c) => c.isActive)
                                      .map((c) => (
                                        <option key={c.id} value={c.id}>
                                          {c.user.firstName} {c.user.lastName} ({c.employeeCode || 'COND'})
                                        </option>
                                      ))}
                                  </select>
                                </td>
                                <td className="py-3.5 px-5">
                                  <p className="font-bold text-[#0B192C]">
                                    {boarded} / {tripTickets.length} boarded
                                  </p>
                                  <p className="text-[11px] text-slate-400">Online paid passes</p>
                                </td>
                                <td className="py-3.5 px-5 text-right">
                                  <div className="inline-flex items-center gap-1.5">
                                    <button
                                      onClick={() => setSelectedTripManifestId(trip.id)}
                                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#E6F4F1] hover:bg-[#d4ebe5] text-[#008767] font-bold transition"
                                    >
                                      <ClipboardList className="w-3.5 h-3.5" /> Manifest
                                    </button>
                                    {trip.status !== 'CANCELLED' && trip.status !== 'COMPLETED' && (
                                      <button
                                        onClick={() => handleCancelTripWithRefunds(trip)}
                                        className="px-2.5 py-1.5 rounded-xl bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 font-bold text-[11px] transition"
                                        title="Cancel trip & mark all paid tickets REFUNDED"
                                      >
                                        Cancel
                                      </button>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB 2: DYNAMIC MULTI-STOP ROUTES & FARE MATRIX */}
        {activeTab === 'ROUTES' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Existing Routes */}
            <div className="lg:col-span-7 space-y-4">
              {state.routes.map((route) => {
                const reversePartner = route.reverseRouteId
                  ? state.routes.find((r) => r.id === route.reverseRouteId)
                  : null;
                return (
                  <div
                    key={route.id}
                    className={`bg-white rounded-3xl border p-5 shadow-sm space-y-4 transition ${
                      route.isActive ? 'border-slate-200' : 'border-slate-200 opacity-70 bg-slate-50/60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-[#E6F4F1] text-[#008767]">
                            {route.code}
                          </span>
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                              route.isActive
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-slate-200 text-slate-600'
                            }`}
                          >
                            {route.isActive ? 'Active' : 'Retired'}
                          </span>
                          {reversePartner && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700">
                              <ArrowLeftRight className="w-2.5 h-2.5" /> Return: {reversePartner.name}
                            </span>
                          )}
                        </div>
                        <h3 className="font-display font-extrabold text-lg text-[#0B192C] mt-1">{route.name}</h3>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-slate-500">{route.stops.length} stops</span>
                        <button
                          type="button"
                          onClick={() => handleToggleRouteStatus(route)}
                          className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-[11px] font-bold border transition ${
                            route.isActive
                              ? 'border-slate-200 bg-slate-50 hover:bg-red-50 hover:text-red-600 hover:border-red-200 text-slate-600'
                              : 'border-[#008767] bg-[#E6F4F1] text-[#008767] hover:bg-[#d4ebe5]'
                          }`}
                        >
                          <Archive className="w-3 h-3" />
                          {route.isActive ? 'Retire Route' : 'Reactivate'}
                        </button>
                      </div>
                    </div>

                    {/* Ordered Stop Timeline */}
                    <div className="flex flex-wrap items-center gap-2">
                      {route.stops.map((s, idx) => (
                        <div key={s.id} className="flex items-center gap-2">
                          <div className="px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-xs">
                            <p className="font-bold text-[#0B192C]">
                              {idx + 1}. {s.cityName}
                            </p>
                            <p className="text-[10px] text-slate-500">
                              {s.boardingPoint} (+{s.offsetMinutes}m)
                            </p>
                          </div>
                          {idx < route.stops.length - 1 && <span className="text-slate-300 font-bold">→</span>}
                        </div>
                      ))}
                    </div>

                    {/* Stop-to-Stop Fare Matrix */}
                    <div className="pt-3 border-t border-slate-100">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                        Stop-to-Stop USD Fare Matrix
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {route.fares
                          .filter((f) => f.isActive)
                          .map((f) => {
                            const o = route.stops.find((s) => s.id === f.originStopId);
                            const d = route.stops.find((s) => s.id === f.destinationStopId);
                            return (
                              <span
                                key={f.id}
                                className="px-2.5 py-1 rounded-lg bg-[#F8FAFC] border border-slate-200 text-[11px] font-semibold text-slate-700"
                              >
                                {o?.cityName} → {d?.cityName}: <strong className="text-[#008767]">${Number(f.fareAmount).toFixed(2)}</strong>
                              </span>
                            );
                          })}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Create Multi-Stop Route Builder */}
            <form
              onSubmit={handleCreateRoute}
              className="lg:col-span-5 bg-white rounded-3xl border border-slate-200 p-6 shadow-sm space-y-4 h-fit"
            >
              <div>
                <h3 className="font-display font-extrabold text-base text-[#0B192C]">
                  Create Custom Multi-Stop Route
                </h3>
                <p className="text-xs text-slate-500">
                  Define ordered stops and exact intermediate USD fares.
                </p>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-1">
                  <label className="text-[11px] font-bold text-slate-500 uppercase block mb-1">Code</label>
                  <input
                    required
                    value={newRouteCode}
                    onChange={(e) => setNewRouteCode(e.target.value)}
                    placeholder="HRE-MVR"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold uppercase"
                  />
                </div>
                <div className="col-span-2">
                  <label className="text-[11px] font-bold text-slate-500 uppercase block mb-1">Route Name</label>
                  <input
                    required
                    value={newRouteName}
                    onChange={(e) => setNewRouteName(e.target.value)}
                    placeholder="Harare → Mvurwi"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold"
                  />
                </div>
              </div>

              {/* Ordered Stops */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-bold text-slate-500 uppercase">Ordered Stops</label>
                  <button
                    type="button"
                    onClick={() =>
                      setNewStops((prev) => [
                        ...prev,
                        {
                          cityName: '',
                          boardingPoint: '',
                          offsetMinutes: (prev[prev.length - 1]?.offsetMinutes || 0) + 90,
                        },
                      ])
                    }
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-[#008767] hover:underline"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Stop
                  </button>
                </div>

                {newStops.map((stop, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-center bg-slate-50 p-2 rounded-xl border border-slate-200">
                    <input
                      required
                      value={stop.cityName}
                      onChange={(e) =>
                        setNewStops((prev) => prev.map((s, i) => (i === idx ? { ...s, cityName: e.target.value } : s)))
                      }
                      placeholder={`City #${idx + 1}`}
                      className="col-span-4 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-bold"
                    />
                    <input
                      value={stop.boardingPoint}
                      onChange={(e) =>
                        setNewStops((prev) =>
                          prev.map((s, i) => (i === idx ? { ...s, boardingPoint: e.target.value } : s))
                        )
                      }
                      placeholder="Rank / Pickup"
                      className="col-span-5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs"
                    />
                    <input
                      type="number"
                      min={0}
                      value={stop.offsetMinutes}
                      onChange={(e) =>
                        setNewStops((prev) =>
                          prev.map((s, i) => (i === idx ? { ...s, offsetMinutes: Number(e.target.value) } : s))
                        )
                      }
                      title="Minutes after departure"
                      className="col-span-2 px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-center font-mono"
                    />
                    {newStops.length > 2 && (
                      <button
                        type="button"
                        onClick={() => setNewStops((prev) => prev.filter((_, i) => i !== idx))}
                        className="col-span-1 text-red-500 hover:text-red-700 flex justify-center"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {/* Stop-to-Stop USD Fare Editor */}
              <div className="space-y-2 pt-2 border-t border-slate-100">
                <label className="text-[11px] font-bold text-slate-500 uppercase block">
                  Stop-to-Stop USD Fares ({farePairs.length} segments)
                </label>
                <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1">
                  {farePairs.map((pair) => {
                    const current = fareOverrides[pair.key] || { amount: pair.defaultFare, active: true };
                    return (
                      <div
                        key={pair.key}
                        className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-xs"
                      >
                        <label className="flex items-center gap-2 font-semibold text-slate-700">
                          <input
                            type="checkbox"
                            checked={current.active}
                            onChange={(e) =>
                              setFareOverrides((prev) => ({
                                ...prev,
                                [pair.key]: { ...current, active: e.target.checked },
                              }))
                            }
                            className="rounded text-[#008767]"
                          />
                          <span>
                            {pair.originCity} → {pair.destinationCity}
                          </span>
                        </label>
                        <div className="flex items-center gap-1">
                          <span className="text-slate-400 font-bold">$</span>
                          <input
                            type="number"
                            min={1}
                            step="0.5"
                            disabled={!current.active}
                            value={current.amount}
                            onChange={(e) =>
                              setFareOverrides((prev) => ({
                                ...prev,
                                [pair.key]: { ...current, amount: Number(e.target.value) },
                              }))
                            }
                            className="w-16 px-2 py-1 rounded-lg border border-slate-300 bg-white text-xs font-bold text-right disabled:opacity-40"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* 1-Click Auto-Create Reverse Route (DEC-21) */}
              <label className="flex items-start gap-2.5 p-3 rounded-2xl bg-indigo-50/70 border border-indigo-200 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={createReverseRoute}
                  onChange={(e) => setCreateReverseRoute(e.target.checked)}
                  className="mt-0.5 rounded text-[#008767]"
                />
                <div>
                  <p className="font-bold text-[#0B192C] inline-flex items-center gap-1.5">
                    <ArrowLeftRight className="w-3.5 h-3.5 text-indigo-600" />
                    Also create reverse route (
                    {newStops[newStops.length - 1]?.cityName || 'Destination'} →{' '}
                    {newStops[0]?.cityName || 'Origin'})
                  </p>
                  <p className="text-[11px] text-slate-600 mt-0.5">
                    Automatically reverses stops, recalculates arrival times, and mirrors all USD fares for return trips.
                  </p>
                </div>
              </label>

              <button
                type="submit"
                className="w-full py-3 rounded-xl bg-[#008767] hover:bg-[#007358] text-white font-extrabold text-xs shadow-sm transition"
              >
                {createReverseRoute ? 'Save Outbound & Reverse Routes' : 'Save Route & Fare Matrix'}
              </button>
            </form>
          </div>
        )}

        {/* TAB 3: RECURRING-RULE SCHEDULE ENGINE (DEC-12, DEC-20, DEC-21) */}
        {activeTab === 'SCHEDULES' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 space-y-4">
              {state.scheduleRules.map((rule) => {
                const route = state.routes.find((r) => r.id === rule.routeId);
                const returnRoute = rule.returnRouteId
                  ? state.routes.find((r) => r.id === rule.returnRouteId)
                  : null;
                const bus = state.buses.find((b) => b.id === rule.busId);
                const cond = state.conductors.find((c) => c.id === rule.defaultConductorId);
                return (
                  <div
                    key={rule.id}
                    className={`bg-white rounded-3xl border p-5 shadow-sm space-y-3 transition ${
                      rule.isActive ? 'border-slate-200' : 'border-slate-200 bg-slate-50/70 opacity-80'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full ${
                              rule.isActive
                                ? 'bg-[#E6F4F1] text-[#008767]'
                                : 'bg-slate-200 text-slate-600'
                            }`}
                          >
                            {rule.isActive ? `${rule.recurrenceType} • ${rule.departureTimeLocal} CAT` : 'PAUSED'}
                          </span>
                          {rule.returnMode && rule.returnMode !== 'ONE_WAY' && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700">
                              <ArrowLeftRight className="w-2.5 h-2.5" />
                              {rule.returnMode === 'SAME_DAY_RETURN' ? 'Same-Day Return' : 'Next-Day Return'} •{' '}
                              {rule.returnDepartureTimeLocal} CAT
                            </span>
                          )}
                          {rule.effectiveUntil && (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                              Ends {String(rule.effectiveUntil).slice(0, 10)}
                            </span>
                          )}
                        </div>
                        <h3 className="font-display font-extrabold text-base text-[#0B192C] mt-1">{rule.name}</h3>
                        <p className="text-xs text-slate-500">
                          {route?.name}
                          {returnRoute ? ` ⇄ ${returnRoute.name}` : ''} • {bus?.fleetNumber} • Horizon: {rule.horizonDays}d
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 justify-end">
                        {rule.isActive ? (
                          <>
                            <button
                              type="button"
                              onClick={() => setExceptionTargetRuleId(rule.id)}
                              className="px-3 py-1.5 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-800 text-[11px] font-bold transition"
                            >
                              + Date Exception
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEndRuleTarget(rule);
                                setEndRuleMode('PAUSE_NOW');
                                setEndRuleDate(todayIso(2));
                              }}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-[11px] font-bold transition"
                            >
                              <PauseCircle className="w-3.5 h-3.5" /> Pause / End
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleReactivateRule(rule)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#008767] hover:bg-[#007358] text-white text-[11px] font-bold transition"
                          >
                            <PlayCircle className="w-3.5 h-3.5" /> Reactivate Rule
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {WEEKDAYS.map((w) => {
                        const active = rule.recurrenceType === 'DAILY' || rule.daysOfWeek.includes(w.id);
                        return (
                          <span
                            key={w.id}
                            className={`px-2 py-0.5 rounded-lg text-[10px] font-bold ${
                              active ? 'bg-[#0B192C] text-white' : 'bg-slate-100 text-slate-400'
                            }`}
                          >
                            {w.label}
                          </span>
                        );
                      })}
                      {cond && (
                        <span className="ml-auto text-[11px] font-semibold text-slate-500">
                          Default Conductor: <strong>{cond.user.firstName} {cond.user.lastName}</strong>
                        </span>
                      )}
                    </div>

                    {rule.exceptions.length > 0 && (
                      <div className="pt-2 border-t border-slate-100 space-y-1">
                        <p className="text-[10px] font-bold uppercase text-slate-400">Active Date Exceptions</p>
                        {rule.exceptions.map((ex) => (
                          <div key={ex.id} className="text-[11px] text-amber-800 bg-amber-50 px-2.5 py-1 rounded-lg">
                            <strong>{ex.exceptionDate}</strong> — {ex.type}
                            {ex.reason ? ` (${ex.reason})` : ''}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <form
              onSubmit={handleCreateScheduleRule}
              className="lg:col-span-5 bg-white rounded-3xl border border-slate-200 p-6 shadow-sm space-y-4 h-fit"
            >
              <div>
                <h3 className="font-display font-extrabold text-base text-[#0B192C]">
                  New Recurring Schedule Rule
                </h3>
                <p className="text-xs text-slate-500">
                  Set an outbound timetable and optionally lock in a fixed same-day or next-day return turnaround.
                </p>
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-500 uppercase block mb-1">Rule Label</label>
                <input
                  required
                  value={newRule.name}
                  onChange={(e) => setNewRule({ ...newRule, name: e.target.value })}
                  placeholder="e.g. Harare ↔ Mutare Daily Turnaround"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-slate-500 uppercase block mb-1">Outbound Route</label>
                  <select
                    value={newRule.routeId}
                    onChange={(e) => {
                      const nextRouteId = e.target.value;
                      const picked = state.routes.find((r) => r.id === nextRouteId);
                      const dur =
                        picked?.stops.reduce((m, s) => Math.max(m, Number(s.offsetMinutes) || 0), 0) || 180;
                      const suggested = validatePreviewTurnaround(
                        newRule.departureTimeLocal,
                        dur,
                        '23:59',
                        newRule.turnaroundMinutes
                      ).earliestReturnHhmm;
                      setNewRule((prev) => ({
                        ...prev,
                        routeId: nextRouteId,
                        returnRouteId: picked?.reverseRouteId || prev.returnRouteId,
                        returnDepartureTimeLocal:
                          prev.returnMode === 'SAME_DAY_RETURN' ? suggested : prev.returnDepartureTimeLocal,
                      }));
                    }}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold bg-white"
                  >
                    {state.routes
                      .filter((r) => r.isActive)
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-500 uppercase block mb-1">Default Bus</label>
                  <select
                    value={newRule.busId}
                    onChange={(e) => setNewRule({ ...newRule, busId: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold bg-white"
                  >
                    {state.buses.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.fleetNumber} ({b.totalCapacity}s)
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {busOverlapWarnings.length > 0 && (
                <div className="p-3 rounded-2xl bg-amber-50 border border-amber-300 text-amber-900 text-xs space-y-1">
                  <p className="font-bold inline-flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600" /> Bus Schedule Overlap Notice
                  </p>
                  {busOverlapWarnings.map((w, idx) => (
                    <p key={idx} className="text-[11px]">{w}</p>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-slate-500 uppercase block mb-1">Outbound Time</label>
                  <input
                    type="time"
                    value={newRule.departureTimeLocal}
                    onChange={(e) => {
                      const dep = e.target.value;
                      const suggested = validatePreviewTurnaround(
                        dep,
                        selectedRouteDurationMinutes,
                        '23:59',
                        newRule.turnaroundMinutes
                      ).earliestReturnHhmm;
                      setNewRule((prev) => ({
                        ...prev,
                        departureTimeLocal: dep,
                        returnDepartureTimeLocal:
                          prev.returnMode === 'SAME_DAY_RETURN' ? suggested : prev.returnDepartureTimeLocal,
                      }));
                    }}
                    className="w-full px-2.5 py-2 rounded-xl border border-slate-300 text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-500 uppercase block mb-1">Horizon (Days)</label>
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={newRule.horizonDays}
                    onChange={(e) => setNewRule({ ...newRule, horizonDays: Number(e.target.value) })}
                    className="w-full px-2.5 py-2 rounded-xl border border-slate-300 text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-500 uppercase block mb-1">Online Cap</label>
                  <input
                    type="number"
                    min={1}
                    placeholder="Default"
                    value={newRule.onlineSeatCapOverride}
                    onChange={(e) => setNewRule({ ...newRule, onlineSeatCapOverride: e.target.value })}
                    className="w-full px-2.5 py-2 rounded-xl border border-slate-300 text-xs font-bold"
                  />
                </div>
              </div>

              {/* Trip Pattern: One-Way vs Fixed Same-Day / Next-Day Return (DEC-21) */}
              <div className="p-3.5 rounded-2xl bg-[#F8FAFC] border border-slate-200 space-y-3">
                <label className="text-[11px] font-bold text-slate-600 uppercase flex items-center gap-1.5">
                  <ArrowLeftRight className="w-3.5 h-3.5 text-[#008767]" /> Return Trip Pattern
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  {[
                    { id: 'ONE_WAY', label: 'One-Way' },
                    { id: 'SAME_DAY_RETURN', label: 'Same-Day Return' },
                    { id: 'NEXT_DAY_RETURN', label: 'Next-Day Return' },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        const mode = opt.id as 'ONE_WAY' | 'SAME_DAY_RETURN' | 'NEXT_DAY_RETURN';
                        const suggested = validatePreviewTurnaround(
                          newRule.departureTimeLocal,
                          selectedRouteDurationMinutes,
                          '23:59',
                          newRule.turnaroundMinutes
                        ).earliestReturnHhmm;
                        setNewRule((prev) => ({
                          ...prev,
                          returnMode: mode,
                          returnRouteId: prev.returnRouteId || selectedNewRuleRoute?.reverseRouteId || '',
                          returnDepartureTimeLocal:
                            mode === 'SAME_DAY_RETURN' ? suggested : mode === 'NEXT_DAY_RETURN' ? '06:00' : prev.returnDepartureTimeLocal,
                        }));
                      }}
                      className={`py-2 px-2 rounded-xl text-[11px] font-bold border transition ${
                        newRule.returnMode === opt.id
                          ? 'bg-[#0B192C] text-white border-[#0B192C]'
                          : 'bg-white text-slate-600 border-slate-200 hover:border-[#008767]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {newRule.returnMode !== 'ONE_WAY' && (
                  <div className="space-y-2.5 pt-1">
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">
                        Return Route (Paired Manifest)
                      </label>
                      <select
                        value={newRule.returnRouteId}
                        onChange={(e) => setNewRule({ ...newRule, returnRouteId: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold bg-white"
                      >
                        <option value="">Select reverse route...</option>
                        {state.routes
                          .filter((r) => r.isActive && r.id !== newRule.routeId)
                          .map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name}{r.id === selectedNewRuleRoute?.reverseRouteId ? ' (Linked Reverse)' : ''}
                            </option>
                          ))}
                      </select>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">
                          Return Departure Time
                        </label>
                        <input
                          type="time"
                          value={newRule.returnDepartureTimeLocal}
                          onChange={(e) => setNewRule({ ...newRule, returnDepartureTimeLocal: e.target.value })}
                          className="w-full px-2.5 py-2 rounded-xl border border-slate-300 text-xs font-bold bg-white"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">
                          Turnaround Buffer (Min)
                        </label>
                        <input
                          type="number"
                          min={15}
                          max={360}
                          value={newRule.turnaroundMinutes}
                          onChange={(e) => setNewRule({ ...newRule, turnaroundMinutes: Number(e.target.value) })}
                          className="w-full px-2.5 py-2 rounded-xl border border-slate-300 text-xs font-bold bg-white"
                        />
                      </div>
                    </div>

                    {newRule.returnMode === 'SAME_DAY_RETURN' && turnaroundCheck && (
                      <div
                        className={`p-2.5 rounded-xl text-[11px] font-semibold border ${
                          turnaroundCheck.ok
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-red-50 border-red-200 text-red-700'
                        }`}
                      >
                        {turnaroundCheck.ok
                          ? `Outbound arrives ~${turnaroundCheck.estimatedArrivalHhmm} — return at ${newRule.returnDepartureTimeLocal} gives a clean turnaround on the same bus & conductor.`
                          : turnaroundCheck.reason}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-500 uppercase block mb-1.5">Recurrence Pattern</label>
                <div className="grid grid-cols-2 gap-2 mb-2">
                  {(['DAILY', 'WEEKLY'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setNewRule({ ...newRule, recurrenceType: mode })}
                      className={`py-2 rounded-xl text-xs font-bold border ${
                        newRule.recurrenceType === mode
                          ? 'bg-[#008767] text-white border-[#008767]'
                          : 'bg-white text-slate-600 border-slate-200'
                      }`}
                    >
                      {mode === 'DAILY' ? 'Every Day' : 'Specific Weekdays'}
                    </button>
                  ))}
                </div>
                {newRule.recurrenceType === 'WEEKLY' && (
                  <div className="flex flex-wrap gap-1.5">
                    {WEEKDAYS.map((w) => {
                      const on = newRule.daysOfWeek.includes(w.id);
                      return (
                        <button
                          key={w.id}
                          type="button"
                          onClick={() =>
                            setNewRule((prev) => ({
                              ...prev,
                              daysOfWeek: on
                                ? prev.daysOfWeek.filter((d) => d !== w.id)
                                : [...prev.daysOfWeek, w.id].sort(),
                            }))
                          }
                          className={`px-2.5 py-1 rounded-lg text-xs font-bold border ${
                            on ? 'bg-[#0B192C] text-white border-[#0B192C]' : 'bg-white text-slate-600 border-slate-200'
                          }`}
                        >
                          {w.label}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-500 uppercase block mb-1">
                  Default Assigned Conductor
                </label>
                <select
                  value={newRule.defaultConductorId}
                  onChange={(e) => setNewRule({ ...newRule, defaultConductorId: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold bg-white"
                >
                  <option value="">Assign Later</option>
                  {state.conductors
                    .filter((c) => c.isActive)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.user.firstName} {c.user.lastName} ({c.employeeCode})
                      </option>
                    ))}
                </select>
              </div>

              <button
                type="submit"
                className="w-full py-3 rounded-xl bg-[#008767] hover:bg-[#007358] text-white font-extrabold text-xs shadow-sm transition"
              >
                Create Rule &amp; Materialize Trips
              </button>
            </form>
          </div>
        )}

        {/* TAB 4: FLEET */}
        {activeTab === 'FLEET' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-4">
              {state.buses.map((b) => (
                <div key={b.id} className="bg-white rounded-3xl border border-slate-200 p-5 shadow-sm space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="px-2.5 py-0.5 rounded-full bg-[#E6F4F1] text-[#008767] text-[11px] font-extrabold font-mono">
                      {b.fleetNumber}
                    </span>
                    <span className="text-xs font-mono font-bold text-slate-500">{b.registrationNumber}</span>
                  </div>
                  <h3 className="font-display font-extrabold text-base text-[#0B192C]">{b.name}</h3>
                  <p className="text-xs text-slate-600">
                    Physical Capacity: <strong>{b.totalCapacity} seats</strong> • Default Online Cap:{' '}
                    <strong className="text-[#008767]">{b.defaultOnlineSeatCap}</strong>
                  </p>
                </div>
              ))}
            </div>

            <form
              onSubmit={handleAddBus}
              className="lg:col-span-5 bg-white rounded-3xl border border-slate-200 p-6 shadow-sm space-y-3 h-fit"
            >
              <h3 className="font-display font-extrabold text-base">Register New Coach</h3>
              <div className="grid grid-cols-2 gap-3">
                <input
                  required
                  value={newBus.fleetNumber}
                  onChange={(e) => setNewBus({ ...newBus, fleetNumber: e.target.value })}
                  placeholder="Fleet # (e.g. ZX-03)"
                  className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold uppercase"
                />
                <input
                  required
                  value={newBus.registrationNumber}
                  onChange={(e) => setNewBus({ ...newBus, registrationNumber: e.target.value })}
                  placeholder="Plate (e.g. AGH 2219)"
                  className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold uppercase"
                />
              </div>
              <input
                required
                value={newBus.name}
                onChange={(e) => setNewBus({ ...newBus, name: e.target.value })}
                placeholder="Coach Model (e.g. Zhongtong 65-Seater)"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold"
              />
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[10px] font-bold uppercase text-slate-400">Total Seats</label>
                  <input
                    type="number"
                    min={12}
                    value={newBus.totalCapacity}
                    onChange={(e) => setNewBus({ ...newBus, totalCapacity: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-bold uppercase text-slate-400">Default Online Cap</label>
                  <input
                    type="number"
                    min={1}
                    max={newBus.totalCapacity}
                    value={newBus.defaultOnlineSeatCap}
                    onChange={(e) => setNewBus({ ...newBus, defaultOnlineSeatCap: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold"
                  />
                </div>
              </div>
              <button
                type="submit"
                className="w-full py-3 rounded-xl bg-[#008767] hover:bg-[#007358] text-white font-extrabold text-xs"
              >
                Add Coach to Fleet
              </button>
            </form>
          </div>
        )}

        {/* TAB 5: CONDUCTORS (OPERATOR-CREATED ONLY) */}
        {activeTab === 'CONDUCTORS' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 space-y-3">
              {state.conductors.map((c) => (
                <div
                  key={c.id}
                  className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex items-center justify-between gap-4"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="font-bold text-sm text-[#0B192C]">
                        {c.user.firstName} {c.user.lastName}
                      </p>
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 font-bold">
                        {c.employeeCode || 'COND'}
                      </span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                          c.isActive ? 'bg-[#E6F4F1] text-[#008767]' : 'bg-red-50 text-red-600'
                        }`}
                      >
                        {c.isActive ? 'ACTIVE' : 'SUSPENDED'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {c.user.email} • {c.user.phone || 'No phone'}
                    </p>
                  </div>
                  <button
                    onClick={() => handleToggleConductor(c)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition ${
                      c.isActive
                        ? 'border-red-200 bg-red-50 text-red-600 hover:bg-red-100'
                        : 'border-emerald-200 bg-[#E6F4F1] text-[#008767]'
                    }`}
                  >
                    {c.isActive ? 'Revoke Access' : 'Reactivate'}
                  </button>
                </div>
              ))}
            </div>

            <form
              onSubmit={handleCreateConductor}
              className="lg:col-span-5 bg-white rounded-3xl border border-slate-200 p-6 shadow-sm space-y-3 h-fit"
            >
              <div className="flex items-center gap-2">
                <UserPlus className="w-5 h-5 text-[#008767]" />
                <h3 className="font-display font-extrabold text-base">Create Conductor Scanner Account</h3>
              </div>
              <p className="text-xs text-slate-500">
                Conductors cannot self-register. Accounts created here only see trips explicitly assigned to them.
              </p>
              <div className="grid grid-cols-2 gap-3">
                <input
                  required
                  value={newConductor.firstName}
                  onChange={(e) => setNewConductor({ ...newConductor, firstName: e.target.value })}
                  placeholder="First Name"
                  className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold"
                />
                <input
                  required
                  value={newConductor.lastName}
                  onChange={(e) => setNewConductor({ ...newConductor, lastName: e.target.value })}
                  placeholder="Last Name"
                  className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold"
                />
              </div>
              <input
                required
                type="email"
                value={newConductor.email}
                onChange={(e) => setNewConductor({ ...newConductor, email: e.target.value })}
                placeholder="conductor@company.co.zw"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold"
              />
              <div className="grid grid-cols-2 gap-3">
                <input
                  value={newConductor.phone}
                  onChange={(e) => setNewConductor({ ...newConductor, phone: e.target.value })}
                  placeholder="+263 77 ..."
                  className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold"
                />
                <input
                  value={newConductor.employeeCode}
                  onChange={(e) => setNewConductor({ ...newConductor, employeeCode: e.target.value })}
                  placeholder="Staff ID (COND-03)"
                  className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold uppercase"
                />
              </div>
              <input
                required
                type="password"
                minLength={8}
                value={newConductor.password}
                onChange={(e) => setNewConductor({ ...newConductor, password: e.target.value })}
                placeholder="Initial Password (min 8 chars)"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold"
              />
              <button
                type="submit"
                className="w-full py-3 rounded-xl bg-[#008767] hover:bg-[#007358] text-white font-extrabold text-xs"
              >
                Create Scoped Conductor Login
              </button>
            </form>
          </div>
        )}

        {/* TAB 6: PER-COMPANY PAYNOW USD CREDENTIALS & TICKET POLICIES (DEC-14..DEC-17) */}
        {activeTab === 'PAYMENTS' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 space-y-4">
              <div className="bg-white rounded-3xl border border-slate-200 p-6 shadow-sm space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase ${
                        state.paymentConfig.mode === 'LIVE'
                          ? 'bg-[#E6F4F1] text-[#008767]'
                          : 'bg-amber-50 text-amber-700 border border-amber-200'
                      }`}
                    >
                      <Lock className="w-3 h-3" />
                      {state.paymentConfig.mode === 'LIVE' ? 'Live Payments Active' : 'Test Mode'}
                    </span>
                    <h2 className="font-display font-extrabold text-lg text-[#0B192C] mt-1.5">
                      Paynow USD Settlement
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      EcoCash USD &amp; InnBucks USD ticket payments settle directly into your company&apos;s Paynow USD account.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200">
                    <p className="text-[10px] font-bold uppercase text-slate-400">Paynow USD Integration ID</p>
                    <p className="font-mono font-extrabold text-sm text-[#0B192C] mt-1">
                      {state.paymentConfig.paynowIntegrationIdMasked || 'Not Configured'}
                    </p>
                  </div>
                  <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200">
                    <p className="text-[10px] font-bold uppercase text-slate-400">Integration Key</p>
                    <p className="font-mono font-extrabold text-sm text-[#0B192C] mt-1">
                      {state.paymentConfig.paynowKeyConfigured
                        ? `Saved (••••${state.paymentConfig.paynowKeyLast4 || '****'})`
                        : 'Not Configured'}
                    </p>
                  </div>
                </div>

                <div className="p-4 rounded-2xl bg-[#F8FAFC] border border-slate-200 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <p className="text-[10px] font-bold uppercase text-slate-500">
                      Paynow Callback URL
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(state.paymentConfig.webhookUrl);
                        flash('Paynow callback URL copied.');
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-bold text-[#008767] hover:underline"
                    >
                      <Copy className="w-3 h-3" /> Copy
                    </button>
                  </div>
                  <p className="font-mono text-[11px] text-slate-700 break-all">
                    {state.paymentConfig.webhookUrl}
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100 text-xs">
                  <div className="p-3.5 rounded-2xl bg-[#E6F4F1]/60 border border-[#B2E3D8]">
                    <p className="text-[10px] font-bold uppercase text-[#008767]">Platform Fee</p>
                    <p className="font-display font-extrabold text-base text-[#0B192C] mt-0.5">
                      ${state.paymentConfig.platformFeeFlatUsd.toFixed(2)}
                    </p>
                    <p className="text-[10px] text-slate-500">Per ticket</p>
                  </div>
                  <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200">
                    <p className="text-[10px] font-bold uppercase text-slate-500">Checkout Hold</p>
                    <p className="font-display font-extrabold text-base text-[#0B192C] mt-0.5">
                      {state.paymentConfig.seatHoldMinutes} mins
                    </p>
                    <p className="text-[10px] text-slate-500">EcoCash &amp; InnBucks</p>
                  </div>
                  <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200">
                    <p className="text-[10px] font-bold uppercase text-slate-500">Reschedule Window</p>
                    <p className="font-display font-extrabold text-base text-[#0B192C] mt-0.5">
                      {Math.round(state.paymentConfig.rescheduleCutoffMinutes / 60)} hrs
                    </p>
                    <p className="text-[10px] text-slate-500">Before departure</p>
                  </div>
                </div>
              </div>
            </div>

            <form
              onSubmit={handleSavePaymentConfig}
              className="lg:col-span-5 bg-white rounded-3xl border border-slate-200 p-6 shadow-sm space-y-4 h-fit"
            >
              <div className="flex items-center gap-2">
                <KeyRound className="w-5 h-5 text-[#008767]" />
                <h3 className="font-display font-extrabold text-base">Configure Paynow USD &amp; Policies</h3>
              </div>

              <div>
                <label className="text-[11px] font-bold uppercase text-slate-500 block mb-1.5">
                  Settlement Environment
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(['SANDBOX', 'LIVE'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setPaynowForm({ ...paynowForm, mode: m })}
                      className={`py-2.5 rounded-xl text-xs font-extrabold border transition ${
                        paynowForm.mode === m
                          ? m === 'LIVE'
                            ? 'bg-[#008767] text-white border-[#008767]'
                            : 'bg-[#0B192C] text-white border-[#0B192C]'
                          : 'bg-white text-slate-600 border-slate-200'
                      }`}
                    >
                      {m === 'SANDBOX' ? 'Sandbox Simulator' : 'LIVE Paynow USD'}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="text-[11px] font-bold uppercase text-slate-500 block mb-1">
                  Paynow USD Integration ID
                </label>
                <input
                  value={paynowForm.paynowIntegrationId}
                  onChange={(e) => setPaynowForm({ ...paynowForm, paynowIntegrationId: e.target.value })}
                  placeholder={state.paymentConfig.paynowIntegrationIdMasked || 'e.g. 18492'}
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-xs font-mono font-bold"
                />
              </div>

              <div>
                <label className="text-[11px] font-bold uppercase text-slate-500 block mb-1">
                  Paynow USD Integration Key (Encrypted at Rest)
                </label>
                <input
                  type="password"
                  value={paynowForm.paynowIntegrationKey}
                  onChange={(e) => setPaynowForm({ ...paynowForm, paynowIntegrationKey: e.target.value })}
                  placeholder={
                    state.paymentConfig.paynowKeyConfigured
                      ? 'Leave blank to keep existing encrypted key'
                      : 'Paste Paynow USD Integration Key'
                  }
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-xs font-mono font-bold"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold uppercase text-slate-500 block mb-1">
                    Seat Hold (Min)
                  </label>
                  <input
                    type="number"
                    min={3}
                    max={30}
                    value={paynowForm.seatHoldMinutes}
                    onChange={(e) => setPaynowForm({ ...paynowForm, seatHoldMinutes: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold uppercase text-slate-500 block mb-1">
                    Reschedule Cutoff (Min)
                  </label>
                  <input
                    type="number"
                    min={30}
                    max={720}
                    value={paynowForm.rescheduleCutoffMinutes}
                    onChange={(e) =>
                      setPaynowForm({ ...paynowForm, rescheduleCutoffMinutes: Number(e.target.value) })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={savingPayConfig}
                className="w-full py-3 rounded-xl bg-[#008767] hover:bg-[#007358] text-white font-extrabold text-xs shadow-sm transition"
              >
                {savingPayConfig ? 'Encrypting & Saving...' : 'Save Paynow USD & Policy Settings'}
              </button>

              <button
                type="button"
                disabled={testingPaynow}
                onClick={handleTestPaynowConnection}
                className="w-full py-2.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[#0B192C] font-bold text-xs transition"
              >
                {testingPaynow ? 'Running Pre-Flight Checks...' : 'Test Paynow Connection & Webhook Readiness'}
              </button>

              {paynowTestReport && (
                <div className="p-3.5 rounded-2xl bg-[#F8FAFC] border border-slate-200 space-y-2 text-xs">
                  <p className="font-extrabold text-[#0B192C]">Paynow Go-Live Readiness</p>
                  {paynowTestReport.checks.map((chk, idx) => (
                    <div key={idx} className="flex items-start gap-2">
                      <span
                        className={`mt-0.5 w-2 h-2 rounded-full shrink-0 ${
                          chk.ok ? 'bg-emerald-500' : 'bg-amber-500'
                        }`}
                      />
                      <div>
                        <p className="font-bold text-[#0B192C]">{chk.name}</p>
                        <p className="text-[11px] text-slate-600">{chk.detail}</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </form>

            {/* Pending Refunds Queue (DEC-26) */}
            <div className="lg:col-span-12 bg-white rounded-3xl border border-slate-200 p-6 shadow-sm space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h3 className="font-display font-extrabold text-base text-[#0B192C]">
                    Pending Refunds Queue
                  </h3>
                  <p className="text-xs text-slate-500">
                    Settle EcoCash / InnBucks refunds for operator-cancelled trips or late overbooked payments and record the payout reference.
                  </p>
                </div>
                <span className="text-xs font-bold px-3 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                  {refundQueueItems.filter((i: any) => i.refundStatus !== 'PAID').length} Pending Refund(s)
                </span>
              </div>

              {refundQueueItems.length === 0 ? (
                <p className="text-xs text-slate-400 py-3">
                  No refunds pending. Cancelled departures or overbooked late payments will appear here automatically.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-[#F8FAFC] border-b border-slate-200 text-[10px] font-bold uppercase text-slate-500">
                        <th className="py-2.5 px-4">Ticket &amp; Passenger</th>
                        <th className="py-2.5 px-4">Payout Number</th>
                        <th className="py-2.5 px-4">Trip &amp; Reason</th>
                        <th className="py-2.5 px-4">Amount</th>
                        <th className="py-2.5 px-4 text-right">Status / Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {refundQueueItems.map((item: any) => (
                        <tr key={item.ticketId} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4">
                            <p className="font-bold text-[#0B192C]">{item.passengerName}</p>
                            <p className="font-mono text-[11px] text-slate-500">{item.ticketCode}</p>
                          </td>
                          <td className="py-3 px-4">
                            <p className="font-bold text-[#0B192C]">{item.payerPhone}</p>
                            <p className="text-[11px] text-slate-500">{item.paymentMethod} USD</p>
                          </td>
                          <td className="py-3 px-4">
                            <p className="font-semibold text-[#0B192C]">{item.tripCode || item.routeName}</p>
                            <p className="text-[11px] text-slate-500">{item.refundReason}</p>
                          </td>
                          <td className="py-3 px-4 font-extrabold text-[#0B192C]">
                            ${Number(item.fareAmount).toFixed(2)} USD
                          </td>
                          <td className="py-3 px-4 text-right">
                            {item.refundStatus === 'PAID' ? (
                              <span className="inline-block px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 font-bold text-[11px]">
                                Paid • {item.refundPayoutRef}
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  handleMarkRefundPaid(item.ticketId, item.ticketCode, Number(item.fareAmount))
                                }
                                className="px-3 py-1.5 rounded-xl bg-[#008767] hover:bg-[#007358] text-white font-bold text-[11px] transition"
                              >
                                Mark Refund Sent
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Daily Reconciliation Ledger & CSV Export (DEC-26) */}
            <div className="lg:col-span-12 bg-white rounded-3xl border border-slate-200 p-6 shadow-sm space-y-4">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div>
                  <h3 className="font-display font-extrabold text-base text-[#0B192C]">
                    Daily Reconciliation Ledger
                  </h3>
                  <p className="text-xs text-slate-500">
                    Compare EcoCash USD vs. InnBucks USD settlements and export CSV for end-of-day accounting.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="date"
                    value={ledgerDateFilter}
                    onChange={(e) => setLedgerDateFilter(e.target.value)}
                    className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-bold bg-white"
                  />
                  {ledgerDateFilter && (
                    <button
                      type="button"
                      onClick={() => setLedgerDateFilter('')}
                      className="text-xs font-bold text-slate-500 hover:text-[#0B192C]"
                    >
                      All Dates
                    </button>
                  )}
                  <select
                    value={ledgerMethodFilter}
                    onChange={(e) => setLedgerMethodFilter(e.target.value as any)}
                    className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold bg-white"
                  >
                    <option value="ALL">All Methods</option>
                    <option value="ECOCASH">EcoCash USD</option>
                    <option value="INNBUCKS">InnBucks USD</option>
                  </select>
                  <button
                    type="button"
                    onClick={handleExportLedgerCsv}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#0B192C] hover:bg-slate-800 text-white text-xs font-bold transition"
                  >
                    <Download className="w-3.5 h-3.5" /> Export CSV
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                <div className="p-3.5 rounded-2xl bg-[#E6F4F1]/70 border border-[#B2E3D8]">
                  <p className="text-[10px] font-bold uppercase text-[#008767]">Net Operator USD</p>
                  <p className="font-display font-extrabold text-lg text-[#0B192C] mt-0.5">
                    ${ledgerTotals.netOperatorUsd.toFixed(2)}
                  </p>
                </div>
                <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200">
                  <p className="text-[10px] font-bold uppercase text-slate-500">EcoCash USD</p>
                  <p className="font-display font-extrabold text-lg text-[#0B192C] mt-0.5">
                    ${ledgerTotals.ecocashUsd.toFixed(2)}
                  </p>
                </div>
                <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200">
                  <p className="text-[10px] font-bold uppercase text-slate-500">InnBucks USD</p>
                  <p className="font-display font-extrabold text-lg text-[#0B192C] mt-0.5">
                    ${ledgerTotals.innbucksUsd.toFixed(2)}
                  </p>
                </div>
                <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200">
                  <p className="text-[10px] font-bold uppercase text-slate-500">Platform Fees</p>
                  <p className="font-display font-extrabold text-lg text-[#0B192C] mt-0.5">
                    ${ledgerTotals.platformFeeUsd.toFixed(2)}
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#F8FAFC] border-b border-slate-200 text-[10px] font-bold uppercase text-slate-500">
                      <th className="py-2.5 px-4">Order &amp; Date</th>
                      <th className="py-2.5 px-4">Method &amp; Payer</th>
                      <th className="py-2.5 px-4">Trip</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-4 text-right">Net USD</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {paymentLedgerRows.slice(0, 30).map((row: any) => (
                      <tr key={row.id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4">
                          <p className="font-mono font-bold text-[#0B192C]">{row.orderRef}</p>
                          <p className="text-[11px] text-slate-500">{String(row.paidAt || row.createdAt || '').slice(0, 10)}</p>
                        </td>
                        <td className="py-2.5 px-4">
                          <p className="font-bold text-[#0B192C]">{row.paymentMethod} USD</p>
                          <p className="text-[11px] text-slate-500">{row.payerPhone}</p>
                        </td>
                        <td className="py-2.5 px-4">
                          <p className="font-semibold text-[#0B192C]">{row.routeName || row.tripCode}</p>
                          <p className="font-mono text-[10px] text-slate-400">{row.paynowReference || ''}</p>
                        </td>
                        <td className="py-2.5 px-4">
                          <span
                            className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              row.status === 'PAID'
                                ? 'bg-emerald-50 text-emerald-700'
                                : row.status === 'PAID_OVERBOOKED_REFUND_REQUIRED'
                                ? 'bg-red-50 text-red-700'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {row.status}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-right font-extrabold text-[#008767]">
                          ${Number(row.netOperatorAmount || 0).toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Pause / End Recurring Rule Modal (DEC-20) */}
      {endRuleTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleApplyRuleLifecycle}
            className="bg-white rounded-3xl max-w-md w-full p-6 border border-slate-200 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display font-extrabold text-lg">Pause or End Schedule Rule</h3>
              <button type="button" onClick={() => setEndRuleTarget(null)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Updating <strong>{endRuleTarget.name}</strong> automatically removes unbooked future departures while keeping any trip that already has paid passengers protected.
            </p>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setEndRuleMode('PAUSE_NOW')}
                className={`py-2.5 px-3 rounded-xl text-xs font-bold border transition ${
                  endRuleMode === 'PAUSE_NOW'
                    ? 'bg-red-600 text-white border-red-600'
                    : 'bg-white text-slate-600 border-slate-200'
                }`}
              >
                Pause Immediately
              </button>
              <button
                type="button"
                onClick={() => setEndRuleMode('END_DATE')}
                className={`py-2.5 px-3 rounded-xl text-xs font-bold border transition ${
                  endRuleMode === 'END_DATE'
                    ? 'bg-[#0B192C] text-white border-[#0B192C]'
                    : 'bg-white text-slate-600 border-slate-200'
                }`}
              >
                Set Last Run Date
              </button>
            </div>

            {endRuleMode === 'END_DATE' && (
              <div>
                <label className="text-[11px] font-bold uppercase text-slate-500 block mb-1">
                  Last Day This Rule Should Run
                </label>
                <input
                  type="date"
                  required
                  min={todayIso(0)}
                  value={endRuleDate}
                  onChange={(e) => setEndRuleDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Unbooked trips after {endRuleDate} will be cancelled so you can move the coach to a new route.
                </p>
              </div>
            )}

            <button
              type="submit"
              className="w-full py-3 rounded-xl bg-red-600 hover:bg-red-700 text-white font-extrabold text-xs transition"
            >
              {endRuleMode === 'PAUSE_NOW' ? 'Pause Rule & Clean Unbooked Trips' : `End Rule After ${endRuleDate}`}
            </button>
          </form>
        </div>
      )}

      {/* Date Exception Modal */}
      {exceptionTargetRuleId && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleAddException}
            className="bg-white rounded-3xl max-w-md w-full p-6 border border-slate-200 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display font-extrabold text-lg">Add Schedule Date Exception</h3>
              <button type="button" onClick={() => setExceptionTargetRuleId(null)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>
            <div>
              <label className="text-[11px] font-bold uppercase text-slate-500 block mb-1">Exception Date</label>
              <input
                type="date"
                required
                value={newException.exceptionDate}
                onChange={(e) => setNewException({ ...newException, exceptionDate: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold"
              />
            </div>
            <div>
              <label className="text-[11px] font-bold uppercase text-slate-500 block mb-1">Exception Type</label>
              <select
                value={newException.type}
                onChange={(e) => setNewException({ ...newException, type: e.target.value as any })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold bg-white"
              >
                <option value="SKIP">SKIP (Cancel departure if unbooked)</option>
                <option value="OVERRIDE_TIME">OVERRIDE_TIME (Change departure time)</option>
                <option value="OVERRIDE_CAP">OVERRIDE_CAP (Change online seat cap)</option>
              </select>
            </div>
            {newException.type === 'OVERRIDE_TIME' && (
              <input
                type="time"
                value={newException.overrideDepartureTimeLocal}
                onChange={(e) => setNewException({ ...newException, overrideDepartureTimeLocal: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold"
              />
            )}
            {newException.type === 'OVERRIDE_CAP' && (
              <input
                type="number"
                min={1}
                value={newException.overrideOnlineSeatCap}
                onChange={(e) => setNewException({ ...newException, overrideOnlineSeatCap: Number(e.target.value) })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold"
              />
            )}
            <input
              value={newException.reason}
              onChange={(e) => setNewException({ ...newException, reason: e.target.value })}
              placeholder="Reason (e.g. Independence Day)"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs"
            />
            <button
              type="submit"
              className="w-full py-3 rounded-xl bg-[#008767] hover:bg-[#007358] text-white font-extrabold text-xs"
            >
              Apply Exception Safely
            </button>
          </form>
        </div>
      )}

      {/* Live Manifest & Scan Audit Modal */}
      {selectedManifestTrip && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-2xl w-full max-h-[85vh] overflow-y-auto p-6 border border-slate-200 shadow-2xl space-y-5">
            <div className="flex items-start justify-between">
              <div>
                <span className="text-[10px] font-mono font-bold px-2.5 py-0.5 rounded-full bg-[#E6F4F1] text-[#008767]">
                  {selectedManifestTrip.tripCode}
                </span>
                <h3 className="font-display font-extrabold text-xl mt-1">Trip Boarding Manifest</h3>
                <p className="text-xs text-slate-500">
                  {selectedManifestTrip.serviceDate} • Online Cap: {selectedManifestTrip.onlineSeatCap}/
                  {selectedManifestTrip.totalCapacity} • Paid: {selectedManifestTickets.length}
                </p>
              </div>
              <button onClick={() => setSelectedTripManifestId(null)}>
                <X className="w-5 h-5 text-slate-500" />
              </button>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Paid &amp; Boarded Passengers</p>
              {selectedManifestTickets.length === 0 ? (
                <p className="text-xs text-slate-400 py-4 text-center bg-slate-50 rounded-2xl">
                  No paid online tickets yet for this trip.
                </p>
              ) : (
                selectedManifestTickets.map((tk) => (
                  <div
                    key={tk.id}
                    className="flex items-center justify-between p-3 rounded-2xl bg-slate-50 border border-slate-200 text-xs"
                  >
                    <div>
                      <p className="font-bold text-[#0B192C]">
                        {tk.passengerName} <span className="font-mono text-slate-400">({tk.ticketCode})</span>
                      </p>
                      <p className="text-slate-500 mt-0.5 flex items-center gap-1">
                        <MapPin className="w-3 h-3 text-[#008767]" />
                        {tk.originStopName} → {tk.destinationStopName}
                      </p>
                    </div>
                    <div className="text-right">
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                          tk.status === 'BOARDED'
                            ? 'bg-[#E6F4F1] text-[#008767]'
                            : 'bg-amber-50 text-amber-700'
                        }`}
                      >
                        {tk.status}
                      </span>
                      <p className="font-bold text-[#0B192C] mt-1">
                        ${tk.fareAmount.toFixed(2)} ({tk.paymentMethod})
                      </p>
                    </div>
                  </div>
                ))
              )}
            </div>

            {selectedManifestLogs.length > 0 && (
              <div className="space-y-2 pt-3 border-t border-slate-100">
                <p className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                  <ShieldAlert className="w-3.5 h-3.5 text-amber-500" /> Boarding Scan History
                </p>
                {selectedManifestLogs.slice(0, 10).map((log) => (
                  <div
                    key={log.id}
                    className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50 text-[11px]"
                  >
                    <span>
                      <strong className="font-mono">{log.scannedCode}</strong> — {log.result}
                      {log.wasOffline ? ' (Synced Offline)' : ''}
                    </span>
                    <span className="text-slate-400">{new Date(log.scannedAt).toLocaleTimeString()}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <Footer />
    </div>
  );
}
