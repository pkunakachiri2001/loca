'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowRight,
  Bus,
  Calendar,
  CalendarClock,
  CheckCircle2,
  Clock,
  Copy,
  History,
  Loader2,
  MapPin,
  Printer,
  QrCode,
  Ticket,
  X,
} from 'lucide-react';
import { Navbar } from '@/components/layout/Navbar';
import { Footer } from '@/components/layout/Footer';
import { getRoleHome, useAuthStore } from '@/store/auth';
import { apiClient } from '@/lib/api';
import {
  buildDemoSignedToken,
  BusTicketRecord,
  computeSegmentCapacity,
  generateDemoTicketCode,
  generateScannableQrDataUrl,
  loadBusDemoState,
  saveBusDemoState,
} from '@/lib/bus-demo';

interface RescheduleCandidate {
  tripId: string;
  tripCode: string;
  serviceDate: string;
  departureTime: string;
  availableSeats: number;
}

function formatReadableDate(isoDate: string): string {
  if (!isoDate) return '';
  const d = new Date(`${isoDate.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString('en-ZW', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function formatHarareTime(isoTimestamp: string): string {
  const d = new Date(isoTimestamp);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-ZW', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Africa/Harare',
  });
}

type TicketLifecycleState =
  | 'CONFIRMED'
  | 'READY_TO_BOARD'
  | 'DEPARTED_LATE'
  | 'ON_BOARD'
  | 'COMPLETED'
  | 'MISSED_BUS'
  | 'RESCHEDULED'
  | 'REFUNDED';

interface TicketClassification {
  tab: 'ACTIVE' | 'HISTORY';
  state: TicketLifecycleState;
  badgeLabel: string;
  badgeClass: string;
  qrDimmed: boolean;
  qrStampLabel?: string;
  qrStampClass?: string;
  strikethroughCode: boolean;
  canReschedule: boolean;
  canCopyQr: boolean;
}

const DEFAULT_TRIP_DURATION_MS = 6 * 60 * 60_000;
const RESCHEDULE_CUTOFF_MS = 2 * 60 * 60_000;
const LATE_DEPARTURE_GRACE_MS = 60 * 60_000;
const POST_ARRIVAL_CLOSE_MS = 4 * 60 * 60_000;

function classifyPassengerTicket(t: BusTicketRecord, nowMs: number): TicketClassification {
  if (t.status === 'REFUNDED') {
    return {
      tab: 'HISTORY',
      state: 'REFUNDED',
      badgeLabel: 'REFUNDED',
      badgeClass: 'bg-sky-500/20 text-sky-200 border border-sky-400/40',
      qrDimmed: true,
      qrStampLabel: 'Refunded',
      qrStampClass: 'bg-sky-600 text-white',
      strikethroughCode: true,
      canReschedule: false,
      canCopyQr: false,
    };
  }

  if (t.status === 'CANCELLED') {
    return {
      tab: 'HISTORY',
      state: 'RESCHEDULED',
      badgeLabel: 'RESCHEDULED',
      badgeClass: 'bg-slate-400/20 text-slate-200 border border-slate-400/40',
      qrDimmed: true,
      qrStampLabel: 'Replaced',
      qrStampClass: 'bg-slate-700 text-white',
      strikethroughCode: true,
      canReschedule: false,
      canCopyQr: false,
    };
  }

  const depMs = new Date(t.departureTime).getTime();
  const parsedArrMs = t.estimatedArrivalTime ? new Date(t.estimatedArrivalTime).getTime() : NaN;
  const arrMs = Number.isFinite(parsedArrMs) && parsedArrMs > depMs ? parsedArrMs : depMs + DEFAULT_TRIP_DURATION_MS;
  const tripEnded =
    t.tripStatus === 'COMPLETED' ||
    t.tripStatus === 'CANCELLED' ||
    (Number.isFinite(arrMs) && nowMs > arrMs + POST_ARRIVAL_CLOSE_MS);

  if (t.status === 'BOARDED' || t.status === 'ALIGHTED') {
    if (tripEnded || t.status === 'ALIGHTED') {
      return {
        tab: 'HISTORY',
        state: 'COMPLETED',
        badgeLabel: 'COMPLETED',
        badgeClass: 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/40',
        qrDimmed: true,
        qrStampLabel: 'Used',
        qrStampClass: 'bg-[#008767] text-white',
        strikethroughCode: false,
        canReschedule: false,
        canCopyQr: false,
      };
    }
    return {
      tab: 'ACTIVE',
      state: 'ON_BOARD',
      badgeLabel: 'ON BOARD • SCANNED',
      badgeClass: 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/50',
      qrDimmed: false,
      strikethroughCode: false,
      canReschedule: false,
      canCopyQr: false,
    };
  }

  // Remaining valid paid tickets (status === 'PAID')
  if (tripEnded) {
    return {
      tab: 'HISTORY',
      state: 'MISSED_BUS',
      badgeLabel: 'MISSED BUS',
      badgeClass: 'bg-red-500/20 text-red-200 border border-red-400/40',
      qrDimmed: true,
      qrStampLabel: 'Expired',
      qrStampClass: 'bg-red-600 text-white',
      strikethroughCode: true,
      canReschedule: false,
      canCopyQr: false,
    };
  }

  if (Number.isFinite(depMs) && nowMs > depMs + LATE_DEPARTURE_GRACE_MS) {
    return {
      tab: 'ACTIVE',
      state: 'DEPARTED_LATE',
      badgeLabel: 'DEPARTED / LATE',
      badgeClass: 'bg-amber-400/20 text-amber-200 border border-amber-300/40',
      qrDimmed: false,
      strikethroughCode: false,
      canReschedule: false,
      canCopyQr: true,
    };
  }

  if (Number.isFinite(depMs) && nowMs >= depMs - RESCHEDULE_CUTOFF_MS) {
    return {
      tab: 'ACTIVE',
      state: 'READY_TO_BOARD',
      badgeLabel: 'READY TO BOARD',
      badgeClass: 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/50',
      qrDimmed: false,
      strikethroughCode: false,
      canReschedule: false,
      canCopyQr: true,
    };
  }

  return {
    tab: 'ACTIVE',
    state: 'CONFIRMED',
    badgeLabel: 'CONFIRMED',
    badgeClass: 'bg-teal-400/20 text-teal-200 border border-teal-300/40',
    qrDimmed: false,
    strikethroughCode: false,
    canReschedule: true,
    canCopyQr: true,
  };
}

export default function MyBusTicketsPage() {
  const router = useRouter();
  const { user, isAuthenticated, isHydrated } = useAuthStore();
  const [tickets, setTickets] = useState<BusTicketRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [usingPreviewMode, setUsingPreviewMode] = useState(false);
  const [activeTab, setActiveTab] = useState<'ACTIVE' | 'HISTORY'>('ACTIVE');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rescheduleTarget, setRescheduleTarget] = useState<BusTicketRecord | null>(null);
  const [rescheduleDateFilter, setRescheduleDateFilter] = useState<string>('');
  const [rescheduleOptions, setRescheduleOptions] = useState<RescheduleCandidate[]>([]);
  const [loadingOptions, setLoadingOptions] = useState(false);
  const [rescheduleBusy, setRescheduleBusy] = useState(false);
  const [rescheduleError, setRescheduleError] = useState<string | null>(null);

  const loadTickets = async () => {
    setLoading(true);
    try {
      const res = await apiClient.get('/bus/my-tickets');
      const rows: any[] = (res.data?.data || []).filter((t: any) =>
        ['PAID', 'BOARDED', 'ALIGHTED', 'REFUNDED', 'CANCELLED'].includes(t.status)
      );
      const mapped: BusTicketRecord[] = await Promise.all(
        rows.map(async (t) => ({
          id: t.id,
          orderId: t.orderId,
          orderRef: t.order?.orderRef || t.orderId,
          tripId: t.tripId,
          tripCode: t.trip?.tripCode || t.tripId,
          routeName: t.trip?.route?.name || 'Bus Route',
          companyName: t.trip?.company?.name || 'Partner Bus Operator',
          busName: t.trip?.bus?.name || 'Coach',
          fleetNumber: t.trip?.bus?.fleetNumber || '',
          departureTime: t.trip?.departureTime || t.createdAt,
          estimatedArrivalTime: t.trip?.estimatedArrivalTime || null,
          tripStatus: t.trip?.status || undefined,
          serviceDate: String(t.trip?.serviceDate || '').slice(0, 10),
          buyerUserId: t.buyerUserId,
          ticketCode: t.ticketCode,
          qrToken: t.qrToken,
          qrCodeDataUrl:
            t.qrCodeDataUrl || (await generateScannableQrDataUrl(t.qrToken, t.ticketCode)),
          passengerName: t.passengerName,
          passengerPhone: t.passengerPhone,
          passengerIdLast4: t.passengerIdLast4,
          originStopId: t.originStopId,
          destinationStopId: t.destinationStopId,
          originStopOrder: t.originStopOrder,
          destinationStopOrder: t.destinationStopOrder,
          originStopName: t.originStopName,
          destinationStopName: t.destinationStopName,
          fareAmount: Number(t.fareAmount || 0),
          currency: t.currency || 'USD',
          paymentMethod: t.order?.paymentMethod || 'ECOCASH',
          status: t.status,
          holdExpiresAt: t.createdAt,
          paidAt: t.order?.paidAt || null,
          boardedAt: t.boardedAt || null,
          boardedStopName: t.boardedStopName || null,
          rescheduledFromTicketId: t.rescheduledFromTicketId || null,
          rescheduleCount: Number(t.rescheduleCount || 0),
          refundEligible: Boolean(t.refundEligible),
          refundReason: t.refundReason || null,
          refundStatus: t.refundStatus || null,
          refundPayoutRef: t.refundPayoutRef || null,
          refundPaidAt: t.refundPaidAt || null,
          createdAt: t.createdAt,
        }))
      );
      setTickets(mapped);
      setUsingPreviewMode(false);
    } catch {
      const local = loadBusDemoState();
      const mine = local.tickets.filter(
        (t) =>
          (user?.role === 'ADMIN' || t.buyerUserId === user?.id) &&
          ['PAID', 'BOARDED', 'ALIGHTED', 'REFUNDED', 'CANCELLED'].includes(t.status)
      );
      const withQr = await Promise.all(
        mine.map(async (t) => {
          const trip = local.trips.find((tr) => tr.id === t.tripId);
          return {
            ...t,
            estimatedArrivalTime: t.estimatedArrivalTime || trip?.estimatedArrivalTime || null,
            tripStatus: t.tripStatus || trip?.status,
            qrCodeDataUrl:
              t.qrCodeDataUrl?.startsWith('data:image/png')
                ? t.qrCodeDataUrl
                : await generateScannableQrDataUrl(t.qrToken, t.ticketCode),
          };
        })
      );
      setTickets(withQr);
      setUsingPreviewMode(true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isHydrated) return;
    if (!isAuthenticated) {
      router.replace('/auth/login?redirect=/dashboard/tickets');
      return;
    }
    if (user?.role !== 'CUSTOMER' && user?.role !== 'ADMIN') {
      router.replace(getRoleHome(user?.role));
      return;
    }
    loadTickets();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHydrated, isAuthenticated, user, router]);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const canRescheduleTicket = (t: BusTicketRecord) => classifyPassengerTicket(t, nowMs).canReschedule;

  const fetchRescheduleDepartures = async (ticket: BusTicketRecord, filterDate: string) => {
    setLoadingOptions(true);
    setRescheduleError(null);
    try {
      if (usingPreviewMode) {
        const local = loadBusDemoState();
        const origTrip = local.trips.find((tr) => tr.id === ticket.tripId);
        const candidates = local.trips
          .filter(
            (tr) =>
              tr.id !== ticket.tripId &&
              tr.routeId === origTrip?.routeId &&
              ['SCHEDULED', 'BOARDING'].includes(tr.status) &&
              new Date(tr.departureTime).getTime() > Date.now() + 15 * 60_000 &&
              (!filterDate || tr.serviceDate === filterDate)
          )
          .sort((a, b) => a.departureTime.localeCompare(b.departureTime))
          .slice(0, 14)
          .map((tr) => {
            const tks = local.tickets.filter((x) => x.tripId === tr.id);
            const cap = computeSegmentCapacity(
              tr.onlineSeatCap,
              tks,
              ticket.originStopOrder,
              ticket.destinationStopOrder
            );
            return {
              tripId: tr.id,
              tripCode: tr.tripCode,
              serviceDate: tr.serviceDate,
              departureTime: tr.departureTime,
              availableSeats: cap.availableSeats,
            };
          })
          .filter((c) => c.availableSeats > 0);
        setRescheduleOptions(candidates);
      } else {
        const originCity = ticket.originStopName.split('(')[0].trim();
        const destCity = ticket.destinationStopName.split('(')[0].trim();
        const dates = filterDate
          ? [filterDate]
          : [0, 1, 2, 3, 4, 5, 6].map((offset) => {
              const d = new Date(Date.now() + offset * 86400_000);
              return d.toISOString().slice(0, 10);
            });
        const allFound: RescheduleCandidate[] = [];
        for (const dt of dates) {
          const r = await apiClient.get('/bus/trips/search', {
            params: { originCity, destinationCity: destCity, date: dt, passengers: 1 },
          });
          for (const item of r.data?.data || []) {
            if (item.tripId !== ticket.tripId && item.capacity?.availableSeats > 0) {
              allFound.push({
                tripId: item.tripId,
                tripCode: item.tripCode,
                serviceDate: item.serviceDate,
                departureTime: item.segment?.boardingTime || item.departureTime,
                availableSeats: item.capacity.availableSeats,
              });
            }
          }
        }
        setRescheduleOptions(allFound);
      }
    } catch {
      setRescheduleError('Could not load alternate departures.');
    } finally {
      setLoadingOptions(false);
    }
  };

  const openRescheduleModal = async (ticket: BusTicketRecord) => {
    setRescheduleTarget(ticket);
    setRescheduleDateFilter('');
    setRescheduleError(null);
    setRescheduleOptions([]);

    if (!canRescheduleTicket(ticket)) {
      setRescheduleError('Rescheduling closes 2 hours before departure. Missed buses are non-refundable.');
      return;
    }

    await fetchRescheduleDepartures(ticket, '');
  };

  const confirmReschedule = async (targetTripId: string) => {
    if (!rescheduleTarget) return;
    setRescheduleBusy(true);
    setRescheduleError(null);
    try {
      if (!usingPreviewMode) {
        const res = await apiClient.post(`/bus/tickets/${rescheduleTarget.id}/reschedule`, {
          targetTripId,
        });
        setNotice(res.data?.message || 'Ticket rescheduled with a new QR pass.');
        setRescheduleTarget(null);
        await loadTickets();
      } else {
        const local = loadBusDemoState();
        const targetTrip = local.trips.find((tr) => tr.id === targetTripId);
        if (!targetTrip) throw new Error('Selected departure not found.');
        const newId = `tkt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const newCode = generateDemoTicketCode();
        const newToken = buildDemoSignedToken({
          t: newId,
          tr: targetTrip.id,
          c: newCode,
          o: rescheduleTarget.originStopOrder,
          d: rescheduleTarget.destinationStopOrder,
        });
        const newQr = await generateScannableQrDataUrl(newToken, newCode);

        const newTicket: BusTicketRecord = {
          ...rescheduleTarget,
          id: newId,
          tripId: targetTrip.id,
          tripCode: targetTrip.tripCode,
          serviceDate: targetTrip.serviceDate,
          departureTime: targetTrip.departureTime,
          estimatedArrivalTime: targetTrip.estimatedArrivalTime,
          tripStatus: targetTrip.status,
          ticketCode: newCode,
          qrToken: newToken,
          qrCodeDataUrl: newQr,
          status: 'PAID',
          boardedAt: null,
          boardedStopName: null,
          rescheduledFromTicketId: rescheduleTarget.id,
          rescheduleCount: (rescheduleTarget.rescheduleCount || 0) + 1,
          createdAt: new Date().toISOString(),
        };

        const updatedTickets = [
          newTicket,
          ...local.tickets.map((t) =>
            t.id === rescheduleTarget.id ? { ...t, status: 'CANCELLED' as const } : t
          ),
        ];
        const updatedTrips = local.trips.map((tr) =>
          tr.id === targetTrip.id || tr.id === rescheduleTarget.tripId
            ? { ...tr, manifestVersion: (tr.manifestVersion || 1) + 1 }
            : tr
        );
        saveBusDemoState({ ...local, tickets: updatedTickets, trips: updatedTrips });
        setNotice(
          `Rescheduled to ${formatReadableDate(targetTrip.serviceDate)} at ${formatHarareTime(targetTrip.departureTime)}! New Ticket Code: ${newCode}`
        );
        setActiveTab('ACTIVE');
        setRescheduleTarget(null);
        await loadTickets();
      }
    } catch (err: any) {
      setRescheduleError(err?.response?.data?.message || err?.message || 'Reschedule failed.');
    } finally {
      setRescheduleBusy(false);
    }
  };

  const copyToken = (ticket: BusTicketRecord) => {
    navigator.clipboard?.writeText(ticket.qrToken);
    setCopiedId(ticket.id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const classifiedTickets = useMemo(
    () =>
      tickets.map((ticket) => ({
        ticket,
        meta: classifyPassengerTicket(ticket, nowMs),
      })),
    [tickets, nowMs]
  );

  const activeTickets = useMemo(
    () =>
      classifiedTickets
        .filter((item) => item.meta.tab === 'ACTIVE')
        .sort(
          (a, b) =>
            new Date(a.ticket.departureTime).getTime() - new Date(b.ticket.departureTime).getTime()
        ),
    [classifiedTickets]
  );

  const historyTickets = useMemo(
    () =>
      classifiedTickets
        .filter((item) => item.meta.tab === 'HISTORY')
        .sort(
          (a, b) =>
            new Date(b.ticket.departureTime).getTime() - new Date(a.ticket.departureTime).getTime()
        ),
    [classifiedTickets]
  );

  const visibleTickets = activeTab === 'ACTIVE' ? activeTickets : historyTickets;

  const findPreviousTicket = (t: BusTicketRecord) =>
    t.rescheduledFromTicketId ? tickets.find((x) => x.id === t.rescheduledFromTicketId) || null : null;
  const findReplacementTicket = (t: BusTicketRecord) =>
    tickets.find((x) => x.rescheduledFromTicketId === t.id) || null;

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

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 pt-28 pb-16 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-12 h-12 rounded-2xl bg-[#E6F4F1] border border-[#B2E3D8] flex items-center justify-center shrink-0">
              <Ticket className="w-6 h-6 text-[#008767]" />
            </div>
            <div>
              <h1 className="text-2xl sm:text-3xl font-display font-extrabold">My Bus Tickets</h1>
              <p className="text-xs sm:text-sm text-slate-500">
                Show your QR ticket or ticket code to the conductor when boarding.
              </p>
            </div>
          </div>

          <Link
            href="/buses"
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#008767] hover:bg-[#007358] text-white text-xs font-extrabold shadow-sm self-start sm:self-auto"
          >
            <Bus className="w-4 h-4" /> Buy Another Ticket
          </Link>
        </div>

        {notice && (
          <div className="px-4 py-3 rounded-2xl bg-[#E6F4F1] border border-[#B2E3D8] text-[#008767] text-xs font-bold flex items-center justify-between">
            <span>{notice}</span>
            <button onClick={() => setNotice(null)}>
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Upcoming & Active vs. Travel History Tabs */}
        {tickets.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('ACTIVE')}
              className={`px-4 py-2 rounded-xl text-xs font-bold border transition inline-flex items-center gap-1.5 ${
                activeTab === 'ACTIVE'
                  ? 'bg-[#0B192C] text-white border-[#0B192C]'
                  : 'bg-white text-slate-600 border-slate-200 hover:border-[#008767]'
              }`}
            >
              <Ticket className="w-3.5 h-3.5" />
              Upcoming &amp; Active ({activeTickets.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('HISTORY')}
              className={`px-4 py-2 rounded-xl text-xs font-bold border transition inline-flex items-center gap-1.5 ${
                activeTab === 'HISTORY'
                  ? 'bg-[#0B192C] text-white border-[#0B192C]'
                  : 'bg-white text-slate-600 border-slate-200 hover:border-[#008767]'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              Travel History ({historyTickets.length})
            </button>
          </div>
        )}

        {visibleTickets.length === 0 ? (
          <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center space-y-3">
            {activeTab === 'ACTIVE' ? (
              <QrCode className="w-12 h-12 text-slate-300 mx-auto" />
            ) : (
              <History className="w-12 h-12 text-slate-300 mx-auto" />
            )}
            <h2 className="font-display font-bold text-lg">
              {activeTab === 'ACTIVE' ? 'No Upcoming or Active Tickets' : 'No Travel History Yet'}
            </h2>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {activeTab === 'ACTIVE'
                ? 'Book a seat on Harare–Bulawayo, Harare–Mutare, or any intermediate town using EcoCash USD or InnBucks USD.'
                : 'Completed journeys, missed departures, rescheduled tickets, and refunded bookings will stay archived here as your travel receipts.'}
            </p>
            {activeTab === 'ACTIVE' && (
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
                <Link
                  href="/buses"
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#008767] hover:bg-[#007358] text-white text-xs font-extrabold transition"
                >
                  Browse Bus Departures
                </Link>
                {historyTickets.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('HISTORY')}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition"
                  >
                    <History className="w-3.5 h-3.5" /> View Travel History ({historyTickets.length})
                  </button>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {visibleTickets.map(({ ticket: t, meta }) => {
              const previousTicket = findPreviousTicket(t);
              const replacementTicket = findReplacementTicket(t);
              const isHistoryCard = meta.tab === 'HISTORY';

              return (
                <div
                  key={t.id}
                  className={`bg-white rounded-3xl border shadow-sm overflow-hidden flex flex-col ${
                    isHistoryCard ? 'border-slate-200 opacity-90' : 'border-slate-200'
                  }`}
                >
                  {/* Ticket Top Banner */}
                  <div
                    className={`px-5 py-4 flex items-center justify-between gap-2 ${
                      isHistoryCard ? 'bg-slate-800 text-white' : 'bg-[#0B192C] text-white'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-[10px] font-bold uppercase tracking-widest text-emerald-400 truncate">
                        {t.companyName} • {t.tripCode}
                      </p>
                      <p className="font-display font-extrabold text-base mt-0.5 truncate">
                        {t.routeName}
                      </p>
                    </div>
                    <span
                      className={`px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase shrink-0 ${meta.badgeClass}`}
                    >
                      {meta.badgeLabel}
                    </span>
                  </div>

                  {/* QR & Core Info */}
                  <div className="p-5 flex-1 flex flex-col gap-4">
                    {/* New ticket rescheduled callout */}
                    {previousTicket && meta.tab === 'ACTIVE' && (
                      <div className="px-3.5 py-2.5 rounded-2xl bg-[#E6F4F1] border border-[#B2E3D8] text-xs text-[#008767] font-semibold flex items-center justify-between gap-2">
                        <span>
                          Rescheduled from <strong>{formatReadableDate(previousTicket.serviceDate)}</strong> → New Date:{' '}
                          <strong>{formatReadableDate(t.serviceDate)}</strong>
                        </span>
                      </div>
                    )}

                    {/* Departed / Late grace notice */}
                    {meta.state === 'DEPARTED_LATE' && (
                      <div className="px-3.5 py-2.5 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        <span>
                          Scheduled departure ({formatHarareTime(t.departureTime)} CAT) has passed. Show this pass to the conductor if the coach is delayed or you are boarding en-route.
                        </span>
                      </div>
                    )}

                    {/* Missed bus notice */}
                    {meta.state === 'MISSED_BUS' && (
                      <div className="px-3.5 py-2.5 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-800 font-semibold">
                        Departure passed without boarding — this ticket is expired and kept here as your payment receipt.
                      </div>
                    )}

                    {/* Old replaced ticket callout pointing straight to new date & code */}
                    {meta.state === 'RESCHEDULED' && (
                      <div className="px-3.5 py-2.5 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                        <p className="font-bold">
                          {replacementTicket
                            ? `Moved to ${formatReadableDate(replacementTicket.serviceDate)} at ${formatHarareTime(replacementTicket.departureTime)} CAT`
                            : 'This ticket was rescheduled to another departure.'}
                        </p>
                        {replacementTicket && (
                          <div className="flex items-center justify-between gap-2 pt-0.5">
                            <span className="text-[11px]">
                              New Ticket Code:{' '}
                              <strong className="font-mono text-[#008767]">
                                {replacementTicket.ticketCode}
                              </strong>
                            </span>
                            <button
                              type="button"
                              onClick={() => setActiveTab('ACTIVE')}
                              className="text-[11px] font-extrabold text-[#008767] hover:underline inline-flex items-center gap-0.5"
                            >
                              View Active Ticket <ArrowRight className="w-3 h-3" />
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="flex flex-col sm:flex-row items-center gap-4">
                      <div className="relative bg-slate-50 p-2.5 rounded-2xl border border-slate-200 shrink-0">
                        <img
                          src={t.qrCodeDataUrl}
                          alt={`Boarding QR ${t.ticketCode}`}
                          className={`w-36 h-36 object-contain bg-white rounded-xl ${
                            meta.qrDimmed ? 'opacity-25 grayscale' : ''
                          }`}
                        />
                        {meta.qrDimmed && meta.qrStampLabel && (
                          <div className="absolute inset-0 flex items-center justify-center">
                            <span
                              className={`px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider -rotate-12 shadow ${
                                meta.qrStampClass || 'bg-slate-700 text-white'
                              }`}
                            >
                              {meta.qrStampLabel}
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="space-y-1.5 text-xs w-full">
                        <p className="text-[10px] font-bold uppercase text-slate-400">Ticket Code</p>
                        <p
                          className={`font-mono text-xl font-black tracking-wider ${
                            meta.strikethroughCode
                              ? 'text-slate-400 line-through'
                              : isHistoryCard
                              ? 'text-slate-600'
                              : 'text-[#008767]'
                          }`}
                        >
                          {t.ticketCode}
                        </p>
                        <p className="font-bold text-sm text-[#0B192C] pt-1">{t.passengerName}</p>
                        <p className="text-slate-500">
                          {t.passengerPhone}
                          {t.passengerIdLast4 ? ` • ID *${t.passengerIdLast4}` : ''}
                        </p>
                        <p className="text-slate-700 font-bold flex items-center gap-1 pt-1">
                          <Clock className="w-3.5 h-3.5 text-[#008767]" />
                          {formatReadableDate(t.serviceDate)} • {formatHarareTime(t.departureTime)} CAT
                        </p>
                      </div>
                    </div>

                    <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-100 text-xs space-y-1.5">
                      <div className="flex items-start gap-2">
                        <MapPin className="w-3.5 h-3.5 text-[#008767] mt-0.5 shrink-0" />
                        <div>
                          <span className="text-slate-400 font-semibold">Board: </span>
                          <strong className="text-[#0B192C]">{t.originStopName}</strong>
                        </div>
                      </div>
                      <div className="flex items-start gap-2">
                        <MapPin className="w-3.5 h-3.5 text-orange-500 mt-0.5 shrink-0" />
                        <div>
                          <span className="text-slate-400 font-semibold">Drop-off: </span>
                          <strong className="text-[#0B192C]">{t.destinationStopName}</strong>
                        </div>
                      </div>
                      <div className="flex items-center justify-between pt-1.5 border-t border-slate-200/70">
                        <span className="text-slate-500">
                          Paid via <strong>{t.paymentMethod} USD</strong>
                        </span>
                        <span className="font-extrabold text-[#0B192C]">${t.fareAmount.toFixed(2)} USD</span>
                      </div>
                    </div>

                    {(meta.state === 'ON_BOARD' || meta.state === 'COMPLETED') && t.boardedAt && (
                      <div className="px-3 py-2 rounded-xl bg-[#E6F4F1] text-[#008767] text-[11px] font-bold flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {meta.state === 'COMPLETED' ? 'Travelled • ' : 'Scanned & '}Boarded at{' '}
                          {t.boardedStopName || t.originStopName} ({formatHarareTime(t.boardedAt)} CAT)
                        </span>
                      </div>
                    )}

                    {meta.state === 'REFUNDED' && (
                      <div className="px-3 py-2 rounded-xl bg-sky-50 border border-sky-200 text-sky-800 text-[11px] font-bold">
                        Operator cancelled departure ({t.refundReason || 'Schedule disruption'}) — Full $
                        {t.fareAmount.toFixed(2)} USD refund
                        {t.refundStatus === 'PAID' && t.refundPayoutRef
                          ? ` paid (Ref: ${t.refundPayoutRef}).`
                          : ' eligible.'}
                      </div>
                    )}

                    {/* Action Bar */}
                    <div className="flex flex-wrap gap-2 mt-auto pt-1">
                      {meta.canReschedule && (
                        <button
                          type="button"
                          onClick={() => openRescheduleModal(t)}
                          className="px-3.5 py-2.5 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 text-xs font-bold inline-flex items-center justify-center gap-1.5 transition"
                        >
                          <CalendarClock className="w-3.5 h-3.5" /> Reschedule
                        </button>
                      )}
                      {meta.canCopyQr && (
                        <button
                          type="button"
                          onClick={() => copyToken(t)}
                          className="flex-1 py-2.5 rounded-xl border border-slate-200 hover:border-[#008767] text-xs font-bold text-slate-700 inline-flex items-center justify-center gap-1.5 transition"
                        >
                          <Copy className="w-3.5 h-3.5 text-[#008767]" />
                          <span>{copiedId === t.id ? 'Copied!' : 'Copy Ticket'}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => window.print()}
                        className={`${
                          !meta.canCopyQr ? 'flex-1 justify-center' : ''
                        } px-3.5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-700 inline-flex items-center gap-1.5 transition`}
                      >
                        <Printer className="w-3.5 h-3.5" />{' '}
                        {isHistoryCard ? 'Print Receipt' : 'Print'}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      {/* Self-Service Reschedule Modal (DEC-17: up to 2h before departure) */}
      {rescheduleTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 border border-slate-200 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                  Reschedule Trip
                </span>
                <h3 className="font-display font-extrabold text-lg text-[#0B192C] mt-1">
                  Move {rescheduleTarget.passengerName}
                </h3>
                <p className="text-xs text-slate-500">
                  {rescheduleTarget.originStopName} → {rescheduleTarget.destinationStopName}
                </p>
              </div>
              <button onClick={() => setRescheduleTarget(null)}>
                <X className="w-5 h-5 text-slate-500" />
              </button>
            </div>

            {rescheduleError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-semibold">
                {rescheduleError}
              </div>
            )}

            {!rescheduleError && (
              <div className="space-y-3">
                {/* Current Trip + New Date Picker */}
                <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 text-xs space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Current Travel Date:</span>
                    <strong className="text-[#0B192C]">
                      {formatReadableDate(rescheduleTarget.serviceDate)} • {formatHarareTime(rescheduleTarget.departureTime)}
                    </strong>
                  </div>
                  <div className="pt-1 border-t border-slate-200/80">
                    <label className="text-[11px] font-bold text-slate-600 flex items-center gap-1.5 mb-1.5">
                      <Calendar className="w-3.5 h-3.5 text-[#008767]" /> Choose New Travel Date
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="date"
                        min={new Date().toISOString().slice(0, 10)}
                        value={rescheduleDateFilter}
                        onChange={(e) => {
                          const nextDate = e.target.value;
                          setRescheduleDateFilter(nextDate);
                          fetchRescheduleDepartures(rescheduleTarget, nextDate);
                        }}
                        className="flex-1 px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-[#0B192C]"
                      />
                      {rescheduleDateFilter && (
                        <button
                          type="button"
                          onClick={() => {
                            setRescheduleDateFilter('');
                            fetchRescheduleDepartures(rescheduleTarget, '');
                          }}
                          className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-[11px] font-bold text-slate-600 hover:bg-slate-100"
                        >
                          All Dates
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Matching Departures */}
                <div className="space-y-2 max-h-64 overflow-y-auto">
                  {loadingOptions ? (
                    <div className="py-6 flex justify-center">
                      <Loader2 className="w-5 h-5 animate-spin text-[#008767]" />
                    </div>
                  ) : rescheduleOptions.length === 0 ? (
                    <p className="text-xs text-slate-500 text-center py-6 bg-slate-50 rounded-2xl">
                      No available departures found for {rescheduleDateFilter ? formatReadableDate(rescheduleDateFilter) : 'upcoming dates'}. Try another date above.
                    </p>
                  ) : (
                    rescheduleOptions.map((opt) => (
                      <div
                        key={opt.tripId}
                        className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-3"
                      >
                        <div className="text-xs">
                          <p className="font-extrabold text-sm text-[#0B192C]">
                            {formatReadableDate(opt.serviceDate)} • {formatHarareTime(opt.departureTime)}
                          </p>
                          <p className="font-mono text-[11px] text-slate-500 mt-0.5">{opt.tripCode}</p>
                          <p className="text-[11px] text-[#008767] font-bold">{opt.availableSeats} seats available</p>
                        </div>
                        <button
                          type="button"
                          disabled={rescheduleBusy}
                          onClick={() => confirmReschedule(opt.tripId)}
                          className="px-3.5 py-2 rounded-xl bg-[#008767] hover:bg-[#007358] text-white text-xs font-extrabold disabled:opacity-50 shrink-0"
                        >
                          {rescheduleBusy ? 'Moving...' : 'Move Here'}
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <Footer />
    </div>
  );
}
