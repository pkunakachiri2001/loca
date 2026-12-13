'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowRight,
  Bus,
  Calendar,
  CalendarClock,
  CheckCircle2,
  Clock,
  Copy,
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
    timeZone: 'Africa/Harare',
  });
}

export default function MyBusTicketsPage() {
  const router = useRouter();
  const { user, isAuthenticated, isHydrated } = useAuthStore();
  const [tickets, setTickets] = useState<BusTicketRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [usingPreviewMode, setUsingPreviewMode] = useState(false);
  const [activeTab, setActiveTab] = useState<'ACTIVE' | 'HISTORY'>('ACTIVE');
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
      const rows: any[] = res.data?.data || [];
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
        mine.map(async (t) => ({
          ...t,
          qrCodeDataUrl:
            t.qrCodeDataUrl?.startsWith('data:image/png')
              ? t.qrCodeDataUrl
              : await generateScannableQrDataUrl(t.qrToken, t.ticketCode),
        }))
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

  const canRescheduleTicket = (t: BusTicketRecord) => {
    if (t.status !== 'PAID') return false;
    const msLeft = new Date(t.departureTime).getTime() - Date.now();
    return msLeft >= 120 * 60_000;
  };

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

  const activeTickets = useMemo(
    () => tickets.filter((t) => t.status === 'PAID' || t.status === 'BOARDED' || t.status === 'ALIGHTED'),
    [tickets]
  );
  const historyTickets = useMemo(
    () => tickets.filter((t) => t.status === 'CANCELLED' || t.status === 'REFUNDED'),
    [tickets]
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

        {/* Active vs. Rescheduled / History Tabs */}
        {tickets.length > 0 && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('ACTIVE')}
              className={`px-4 py-2 rounded-xl text-xs font-bold border transition ${
                activeTab === 'ACTIVE'
                  ? 'bg-[#0B192C] text-white border-[#0B192C]'
                  : 'bg-white text-slate-600 border-slate-200 hover:border-[#008767]'
              }`}
            >
              Active Tickets ({activeTickets.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('HISTORY')}
              className={`px-4 py-2 rounded-xl text-xs font-bold border transition ${
                activeTab === 'HISTORY'
                  ? 'bg-[#0B192C] text-white border-[#0B192C]'
                  : 'bg-white text-slate-600 border-slate-200 hover:border-[#008767]'
              }`}
            >
              Rescheduled &amp; Refunded ({historyTickets.length})
            </button>
          </div>
        )}

        {visibleTickets.length === 0 ? (
          <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center space-y-3">
            <QrCode className="w-12 h-12 text-slate-300 mx-auto" />
            <h2 className="font-display font-bold text-lg">
              {activeTab === 'ACTIVE' ? 'No Active Bus Tickets' : 'No Rescheduled or Refunded Tickets'}
            </h2>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {activeTab === 'ACTIVE'
                ? 'Book a seat on Harare–Bulawayo, Harare–Mutare, or any intermediate town using EcoCash USD or InnBucks USD.'
                : 'Tickets you move to another travel date or refunded trips will appear here for reference.'}
            </p>
            {activeTab === 'ACTIVE' && (
              <Link
                href="/buses"
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#008767] text-white text-xs font-extrabold mt-2"
              >
                Browse Bus Departures
              </Link>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {visibleTickets.map((t) => {
              const previousTicket = findPreviousTicket(t);
              const replacementTicket = findReplacementTicket(t);
              const isReplaced = t.status === 'CANCELLED';

              return (
              <div
                key={t.id}
                className={`bg-white rounded-3xl border shadow-sm overflow-hidden flex flex-col ${
                  isReplaced ? 'border-slate-200 opacity-85' : 'border-slate-200'
                }`}
              >
                {/* Ticket Top Banner */}
                <div className="bg-[#0B192C] text-white px-5 py-4 flex items-center justify-between">
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-widest text-emerald-400">
                      {t.companyName} • {t.tripCode}
                    </p>
                    <p className="font-display font-extrabold text-base mt-0.5">{t.routeName}</p>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase ${
                      t.status === 'BOARDED'
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/40'
                        : t.status === 'REFUNDED'
                        ? 'bg-sky-500/20 text-sky-200 border border-sky-400/40'
                        : t.status === 'CANCELLED'
                        ? 'bg-red-500/20 text-red-200 border border-red-400/40'
                        : 'bg-amber-400/20 text-amber-200 border border-amber-300/40'
                    }`}
                  >
                    {t.status === 'BOARDED'
                      ? 'BOARDED'
                      : t.status === 'REFUNDED'
                      ? 'REFUNDED'
                      : t.status === 'CANCELLED'
                      ? 'REPLACED'
                      : 'READY TO BOARD'}
                  </span>
                </div>

                {/* QR & Core Info */}
                <div className="p-5 flex-1 flex flex-col gap-4">
                  {/* New ticket rescheduled callout */}
                  {previousTicket && t.status === 'PAID' && (
                    <div className="px-3.5 py-2.5 rounded-2xl bg-[#E6F4F1] border border-[#B2E3D8] text-xs text-[#008767] font-semibold flex items-center justify-between gap-2">
                      <span>
                        Rescheduled from <strong>{formatReadableDate(previousTicket.serviceDate)}</strong> → New Date:{' '}
                        <strong>{formatReadableDate(t.serviceDate)}</strong>
                      </span>
                    </div>
                  )}

                  {/* Old replaced ticket callout pointing straight to new date & code */}
                  {isReplaced && (
                    <div className="px-3.5 py-2.5 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                      <p className="font-bold">
                        {replacementTicket
                          ? `Moved to ${formatReadableDate(replacementTicket.serviceDate)} at ${formatHarareTime(replacementTicket.departureTime)}`
                          : 'This ticket was rescheduled to another departure.'}
                      </p>
                      {replacementTicket && (
                        <div className="flex items-center justify-between gap-2 pt-0.5">
                          <span className="text-[11px]">
                            Use new Ticket Code: <strong className="font-mono text-[#008767]">{replacementTicket.ticketCode}</strong>
                          </span>
                          <button
                            type="button"
                            onClick={() => setActiveTab('ACTIVE')}
                            className="text-[11px] font-extrabold text-[#008767] hover:underline inline-flex items-center gap-0.5"
                          >
                            View New Ticket <ArrowRight className="w-3 h-3" />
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
                          isReplaced ? 'opacity-25 grayscale' : ''
                        }`}
                      />
                      {isReplaced && (
                        <div className="absolute inset-0 flex items-center justify-center">
                          <span className="px-2.5 py-1 rounded-lg bg-red-600 text-white text-[10px] font-black uppercase tracking-wider -rotate-12 shadow">
                            Replaced
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="space-y-1.5 text-xs w-full">
                      <p className="text-[10px] font-bold uppercase text-slate-400">Ticket Code</p>
                      <p
                        className={`font-mono text-xl font-black tracking-wider ${
                          isReplaced ? 'text-slate-400 line-through' : 'text-[#008767]'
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
                        {formatReadableDate(t.serviceDate)} • {formatHarareTime(t.departureTime)}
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

                  {t.status === 'BOARDED' && t.boardedAt && (
                    <div className="px-3 py-2 rounded-xl bg-[#E6F4F1] text-[#008767] text-[11px] font-bold flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>
                        Scanned &amp; Boarded at {t.boardedStopName || t.originStopName} (
                        {new Date(t.boardedAt).toLocaleTimeString()})
                      </span>
                    </div>
                  )}

                  {t.status === 'REFUNDED' && (
                    <div className="px-3 py-2 rounded-xl bg-sky-50 border border-sky-200 text-sky-800 text-[11px] font-bold">
                      Operator cancelled departure ({t.refundReason || 'Schedule disruption'}) — Full ${t.fareAmount.toFixed(2)} USD refund eligible.
                    </div>
                  )}

                  {!isReplaced && (
                    <div className="flex flex-wrap gap-2 mt-auto pt-1">
                      {t.status === 'PAID' && (
                        <button
                          type="button"
                          onClick={() => openRescheduleModal(t)}
                          className="px-3.5 py-2.5 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 text-xs font-bold inline-flex items-center justify-center gap-1.5 transition"
                        >
                          <CalendarClock className="w-3.5 h-3.5" /> Reschedule
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => copyToken(t)}
                        className="flex-1 py-2.5 rounded-xl border border-slate-200 hover:border-[#008767] text-xs font-bold text-slate-700 inline-flex items-center justify-center gap-1.5 transition"
                      >
                        <Copy className="w-3.5 h-3.5 text-[#008767]" />
                        <span>{copiedId === t.id ? 'Copied!' : 'Copy Ticket'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => window.print()}
                        className="px-3.5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-700 inline-flex items-center gap-1.5 transition"
                      >
                        <Printer className="w-3.5 h-3.5" /> Print
                      </button>
                    </div>
                  )}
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
