'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowRight,
  Bus,
  Calendar,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Loader2,
  Lock,
  MapPin,
  QrCode,
  Search,
  ShieldCheck,
  Smartphone,
  Ticket,
  Users,
  X,
} from 'lucide-react';
import { Navbar } from '@/components/layout/Navbar';
import { Footer } from '@/components/layout/Footer';
import { useAuthStore } from '@/store/auth';
import { apiClient } from '@/lib/api';
import {
  buildDemoSignedToken,
  BusDemoState,
  BusTicketRecord,
  computeSegmentCapacity,
  formatHarareTime,
  generateDemoTicketCode,
  generateScannableQrDataUrl,
  isSegmentBookable,
  loadBusDemoState,
  saveBusDemoState,
  todayIso,
} from '@/lib/bus-demo';

interface SearchResultTrip {
  tripId: string;
  tripCode: string;
  serviceDate: string;
  status: string;
  companyName: string;
  busName: string;
  fleetNumber: string;
  amenities: string[];
  routeName: string;
  stops: Array<{ id: string; stopOrder: number; cityName: string; boardingPoint: string; offsetMinutes: number }>;
  segment: {
    originStopId: string;
    originCity: string;
    originBoardingPoint: string;
    originStopOrder: number;
    destinationStopId: string;
    destinationCity: string;
    destinationBoardingPoint: string;
    destinationStopOrder: number;
    boardingTime: string;
    estimatedArrivalTime: string;
    fareUsd: number;
    currency: string;
  };
  capacity: {
    totalCapacity: number;
    onlineSeatCap: number;
    availableSeats: number;
    canBookRequestedQty: boolean;
  };
}

interface PendingCheckoutSession {
  orderId: string;
  orderRef: string;
  method: 'ECOCASH' | 'INNBUCKS';
  totalAmount: number;
  payerPhone: string;
  holdExpiresAt: string;
  instructions: string;
  innbucksAuthCode?: string;
  innbucksDeepLink?: string;
  innbucksQrDataUrl?: string;
  tickets: BusTicketRecord[];
  isLocalPreview: boolean;
}

export default function BusBookingPage() {
  const router = useRouter();
  const { user, isAuthenticated, isHydrated } = useAuthStore();

  const [demoState, setDemoState] = useState<BusDemoState>(() => loadBusDemoState());
  const [usingPreviewMode, setUsingPreviewMode] = useState(false);
  const [searching, setSearching] = useState(false);

  const [originCity, setOriginCity] = useState('Harare');
  const [destinationCity, setDestinationCity] = useState('Bulawayo');
  const [travelDate, setTravelDate] = useState(todayIso(0));
  const [passengersCount, setPassengersCount] = useState(1);

  const [results, setResults] = useState<SearchResultTrip[]>([]);
  const [departedCountForDate, setDepartedCountForDate] = useState<number>(0);
  const [autoDateNotice, setAutoDateNotice] = useState<string | null>(null);
  const [availableCities, setAvailableCities] = useState<string[]>([
    'Harare',
    'Kadoma',
    'Kwekwe',
    'Gweru',
    'Bulawayo',
    'Marondera',
    'Rusape',
    'Mutare',
  ]);

  // Checkout modal state
  const [selectedTrip, setSelectedTrip] = useState<SearchResultTrip | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<'ECOCASH' | 'INNBUCKS'>('ECOCASH');
  const [payerPhone, setPayerPhone] = useState('+263 77 ');
  const [passengerForms, setPassengerForms] = useState<
    Array<{ passengerName: string; passengerPhone: string; passengerIdLast4: string }>
  >([]);
  const [submitting, setSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [pendingOrder, setPendingOrder] = useState<PendingCheckoutSession | null>(null);
  const [issuedTickets, setIssuedTickets] = useState<BusTicketRecord[] | null>(null);
  const [holdSecondsLeft, setHoldSecondsLeft] = useState<number>(600);
  const [checkoutIdempotencyKey, setCheckoutIdempotencyKey] = useState<string>('');
  const [retryingPayment, setRetryingPayment] = useState(false);

  const validateClientMobilePhone = (raw: string, method: 'ECOCASH' | 'INNBUCKS'): string | null => {
    const digits = raw.replace(/\D/g, '');
    let local = digits;
    if (digits.startsWith('263') && digits.length >= 12) local = `0${digits.slice(3, 12)}`;
    else if (digits.startsWith('7') && digits.length === 9) local = `0${digits}`;
    if (!/^07[1378]\d{7}$/.test(local)) {
      return 'Enter a valid 10-digit Zimbabwe mobile number (e.g. +263 77 123 4567).';
    }
    if (method === 'ECOCASH' && !/^07[78]\d{7}$/.test(local)) {
      return `EcoCash USD requires an Econet number (077 or 078). Switch to InnBucks or enter an Econet number.`;
    }
    return null;
  };

  // Live 1-second countdown + automatic 5-second Paynow status polling (DEC-16)
  useEffect(() => {
    if (!pendingOrder) return;

    const updateClock = () => {
      const diff = Math.max(0, Math.floor((new Date(pendingOrder.holdExpiresAt).getTime() - Date.now()) / 1000));
      setHoldSecondsLeft(diff);
      if (diff <= 0) {
        if (pendingOrder.isLocalPreview) {
          const current = loadBusDemoState();
          const tickets = current.tickets.map((t) =>
            t.orderId === pendingOrder.orderId && t.status === 'HELD' ? { ...t, status: 'EXPIRED' as const } : t
          );
          saveBusDemoState({ ...current, tickets });
        }
        setPendingOrder(null);
        setCheckoutError('Payment time expired. Please try booking again.');
      }
    };

    updateClock();
    const secTimer = window.setInterval(updateClock, 1000);
    const pollTimer = window.setInterval(async () => {
      if (pendingOrder.isLocalPreview) return;
      try {
        const res = await apiClient.get(`/bus/orders/${pendingOrder.orderId}/status`);
        const st = res.data?.data;
        if (st?.status === 'PAID') {
          setIssuedTickets(st.tickets || []);
          setPendingOrder(null);
        } else if (st?.status === 'EXPIRED' || st?.status === 'FAILED') {
          setPendingOrder(null);
          setCheckoutError('Seat hold expired or payment failed — seats released.');
        }
      } catch {
        // Retry on next 5-second poll
      }
    }, 5000);

    return () => {
      window.clearInterval(secTimer);
      window.clearInterval(pollTimer);
    };
  }, [pendingOrder]);

  useEffect(() => {
    if (!isHydrated) return;
    if (isAuthenticated && user?.role === 'BUS_CONDUCTOR') {
      router.replace('/bus/scanner');
      return;
    }
    if (isAuthenticated && user?.role === 'INSURANCE_AGENT') {
      router.replace('/insurance/dashboard');
      return;
    }
  }, [isHydrated, isAuthenticated, user, router]);

  const computeLocalSearch = (
    st: BusDemoState,
    orig: string,
    dest: string,
    date: string,
    qty: number
  ): { trips: SearchResultTrip[]; departedCount: number } => {
    const oLow = orig.trim().toLowerCase();
    const dLow = dest.trim().toLowerCase();
    const out: SearchResultTrip[] = [];
    let departedCount = 0;

    for (const trip of st.trips) {
      if (trip.serviceDate !== date || !['SCHEDULED', 'BOARDING'].includes(trip.status)) continue;
      const route = st.routes.find((r) => r.id === trip.routeId && r.isActive);
      const bus = st.buses.find((b) => b.id === trip.busId);
      if (!route || !bus) continue;

      const stops = [...route.stops].sort((a, b) => a.stopOrder - b.stopOrder);
      const oStop = stops.find((s) => s.cityName.toLowerCase() === oLow && s.canBoard);
      const dStop = stops.find(
        (s) => s.cityName.toLowerCase() === dLow && s.canAlight && oStop && s.stopOrder > oStop.stopOrder
      );
      if (!oStop || !dStop) continue;

      const fare = route.fares.find(
        (f) => f.originStopId === oStop.id && f.destinationStopId === dStop.id && f.isActive
      );
      if (!fare) continue;

      // Stop-aware departure cutoff: never show departed buses as bookable
      if (!isSegmentBookable(trip.departureTime, oStop.offsetMinutes)) {
        departedCount++;
        continue;
      }

      const tripTickets = st.tickets.filter((tk) => tk.tripId === trip.id);
      const cap = computeSegmentCapacity(trip.onlineSeatCap, tripTickets, oStop.stopOrder, dStop.stopOrder);
      const depMs = new Date(trip.departureTime).getTime();

      out.push({
        tripId: trip.id,
        tripCode: trip.tripCode,
        serviceDate: trip.serviceDate,
        status: trip.status,
        companyName: st.company.name,
        busName: bus.name,
        fleetNumber: bus.fleetNumber,
        amenities: bus.amenities,
        routeName: route.name,
        stops,
        segment: {
          originStopId: oStop.id,
          originCity: oStop.cityName,
          originBoardingPoint: oStop.boardingPoint,
          originStopOrder: oStop.stopOrder,
          destinationStopId: dStop.id,
          destinationCity: dStop.cityName,
          destinationBoardingPoint: dStop.boardingPoint,
          destinationStopOrder: dStop.stopOrder,
          boardingTime: new Date(depMs + oStop.offsetMinutes * 60_000).toISOString(),
          estimatedArrivalTime: new Date(depMs + dStop.offsetMinutes * 60_000).toISOString(),
          fareUsd: Number(fare.fareAmount),
          currency: fare.currency || 'USD',
        },
        capacity: {
          totalCapacity: trip.totalCapacity,
          onlineSeatCap: trip.onlineSeatCap,
          availableSeats: cap.availableSeats,
          canBookRequestedQty: cap.availableSeats >= qty,
        },
      });
    }

    return { trips: out, departedCount };
  };

  const runSearch = async (
    orig = originCity,
    dest = destinationCity,
    date = travelDate,
    qty = passengersCount,
    allowAutoAdvanceTomorrow = false
  ) => {
    setSearching(true);
    setAutoDateNotice(null);
    try {
      const [stopsRes, tripsRes] = await Promise.all([
        apiClient.get('/bus/stops'),
        apiClient.get('/bus/trips/search', {
          params: { originCity: orig, destinationCity: dest, date, passengers: qty },
        }),
      ]);
      if (stopsRes.data?.data?.cities?.length) {
        setAvailableCities(stopsRes.data.data.cities);
      }
      const mapped: SearchResultTrip[] = (tripsRes.data?.data || []).map((item: any) => ({
        tripId: item.tripId,
        tripCode: item.tripCode,
        serviceDate: item.serviceDate,
        status: item.status,
        companyName: item.company?.name || 'Partner Bus Operator',
        busName: item.bus?.name || 'Coach',
        fleetNumber: item.bus?.fleetNumber || '',
        amenities: item.bus?.amenities || [],
        routeName: item.route?.name || '',
        stops: item.route?.stops || [],
        segment: item.segment,
        capacity: item.capacity,
      }));
      const depCount = Number(tripsRes.data?.meta?.departedCount || 0);

      if (allowAutoAdvanceTomorrow && mapped.length === 0 && depCount > 0 && date === todayIso(0)) {
        const tomorrow = todayIso(1);
        setTravelDate(tomorrow);
        const tomorrowRes = await apiClient.get('/bus/trips/search', {
          params: { originCity: orig, destinationCity: dest, date: tomorrow, passengers: qty },
        });
        const tomorrowMapped: SearchResultTrip[] = (tomorrowRes.data?.data || []).map((item: any) => ({
          tripId: item.tripId,
          tripCode: item.tripCode,
          serviceDate: item.serviceDate,
          status: item.status,
          companyName: item.company?.name || 'Partner Bus Operator',
          busName: item.bus?.name || 'Coach',
          fleetNumber: item.bus?.fleetNumber || '',
          amenities: item.bus?.amenities || [],
          routeName: item.route?.name || '',
          stops: item.route?.stops || [],
          segment: item.segment,
          capacity: item.capacity,
        }));
        setResults(tomorrowMapped);
        setDepartedCountForDate(0);
        setAutoDateNotice('All buses for today have already departed — showing tomorrow’s available departures.');
        setUsingPreviewMode(false);
        return;
      }

      setResults(mapped);
      setDepartedCountForDate(depCount);
      setUsingPreviewMode(false);
    } catch {
      const local = loadBusDemoState();
      setDemoState(local);
      const citySet = new Set<string>();
      local.routes.forEach((r) => r.stops.forEach((s) => citySet.add(s.cityName)));
      setAvailableCities(Array.from(citySet));
      const localRes = computeLocalSearch(local, orig, dest, date, qty);

      if (allowAutoAdvanceTomorrow && localRes.trips.length === 0 && localRes.departedCount > 0 && date === todayIso(0)) {
        const tomorrow = todayIso(1);
        setTravelDate(tomorrow);
        const tomorrowLocal = computeLocalSearch(local, orig, dest, tomorrow, qty);
        setResults(tomorrowLocal.trips);
        setDepartedCountForDate(0);
        setAutoDateNotice('All buses for today have already departed — showing tomorrow’s available departures.');
        setUsingPreviewMode(true);
        return;
      }

      setResults(localRes.trips);
      setDepartedCountForDate(localRes.departedCount);
      setUsingPreviewMode(true);
    } finally {
      setSearching(false);
    }
  };

  useEffect(() => {
    runSearch(originCity, destinationCity, travelDate, passengersCount, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openCheckout = (trip: SearchResultTrip) => {
    if (!isAuthenticated) {
      router.push('/auth/login?redirect=/buses');
      return;
    }
    setSelectedTrip(trip);
    setCheckoutError(null);
    setPendingOrder(null);
    setIssuedTickets(null);
    setCheckoutIdempotencyKey(`chk-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
    const defaultPhone = user?.phone || user?.phoneNumber || '+263 77 312 4400';
    setPayerPhone(defaultPhone);
    setPassengerForms(
      Array.from({ length: passengersCount }, (_, idx) => ({
        passengerName: idx === 0 && user ? `${user.firstName} ${user.lastName}`.trim() : '',
        passengerPhone: idx === 0 ? defaultPhone : '',
        passengerIdLast4: '',
      }))
    );
  };

  const handleInitiateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTrip || !user) return;
    setCheckoutError(null);

    for (let i = 0; i < passengerForms.length; i++) {
      if (!passengerForms[i].passengerName.trim()) {
        setCheckoutError(`Enter full name for Passenger #${i + 1}.`);
        return;
      }
    }

    const phoneErr = validateClientMobilePhone(payerPhone, paymentMethod);
    if (phoneErr) {
      setCheckoutError(phoneErr);
      return;
    }

    setSubmitting(true);
    const totalAmount = Number((selectedTrip.segment.fareUsd * passengerForms.length).toFixed(2));

    try {
      if (!usingPreviewMode) {
        const res = await apiClient.post('/bus/orders', {
          tripId: selectedTrip.tripId,
          originStopId: selectedTrip.segment.originStopId,
          destinationStopId: selectedTrip.segment.destinationStopId,
          paymentMethod,
          payerPhone,
          passengers: passengerForms,
          idempotencyKey: checkoutIdempotencyKey || undefined,
        });
        const data = res.data?.data;
        setPendingOrder({
          orderId: data.order.id,
          orderRef: data.order.orderRef,
          method: paymentMethod,
          totalAmount: Number(data.order.totalAmount),
          payerPhone,
          holdExpiresAt: data.order.holdExpiresAt,
          instructions: data.payment.instructions,
          innbucksAuthCode: data.payment.innbucksAuthCode,
          innbucksDeepLink: data.payment.innbucksDeepLink,
          innbucksQrDataUrl: data.payment.innbucksQrDataUrl,
          tickets: data.tickets,
          isLocalPreview: false,
        });
      } else {
        // Local preview checkout with real segment-aware capacity check + real scannable QR codes
        const current = loadBusDemoState();
        const trip = current.trips.find((t) => t.id === selectedTrip.tripId);
        if (!trip) throw new Error('Trip no longer exists.');
        const originStopObj = selectedTrip.stops.find((s) => s.id === selectedTrip.segment.originStopId);
        if (!isSegmentBookable(trip.departureTime, originStopObj?.offsetMinutes || 0)) {
          throw new Error(`This bus has already departed or closed boarding at ${selectedTrip.segment.originCity}. Please choose an upcoming departure.`);
        }
        const tripTickets = current.tickets.filter((tk) => tk.tripId === trip.id);
        const cap = computeSegmentCapacity(
          trip.onlineSeatCap,
          tripTickets,
          selectedTrip.segment.originStopOrder,
          selectedTrip.segment.destinationStopOrder
        );
        if (cap.availableSeats < passengerForms.length) {
          throw new Error(`Only ${cap.availableSeats} online seat(s) left on this segment.`);
        }

        const orderId = `ord-${Date.now()}`;
        const orderRef = `ORD-${Date.now().toString(36).toUpperCase().slice(-6)}`;
        const holdExpiresAt = new Date(Date.now() + 10 * 60_000).toISOString();

        const heldTickets: BusTicketRecord[] = [];
        for (const pax of passengerForms) {
          const ticketId = `tkt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          const ticketCode = generateDemoTicketCode();
          const qrToken = buildDemoSignedToken({
            t: ticketId,
            tr: trip.id,
            c: ticketCode,
            o: selectedTrip.segment.originStopOrder,
            d: selectedTrip.segment.destinationStopOrder,
          });
          const qrCodeDataUrl = await generateScannableQrDataUrl(qrToken, ticketCode);

          heldTickets.push({
            id: ticketId,
            orderId,
            orderRef,
            tripId: trip.id,
            tripCode: trip.tripCode,
            routeName: selectedTrip.routeName,
            companyName: selectedTrip.companyName,
            busName: selectedTrip.busName,
            fleetNumber: selectedTrip.fleetNumber,
            departureTime: selectedTrip.segment.boardingTime,
            serviceDate: selectedTrip.serviceDate,
            buyerUserId: user.id,
            ticketCode,
            qrToken,
            qrCodeDataUrl,
            passengerName: pax.passengerName.trim(),
            passengerPhone: (pax.passengerPhone || payerPhone).trim(),
            passengerIdLast4: pax.passengerIdLast4.trim().slice(-4) || null,
            originStopId: selectedTrip.segment.originStopId,
            destinationStopId: selectedTrip.segment.destinationStopId,
            originStopOrder: selectedTrip.segment.originStopOrder,
            destinationStopOrder: selectedTrip.segment.destinationStopOrder,
            originStopName: `${selectedTrip.segment.originCity} (${selectedTrip.segment.originBoardingPoint})`,
            destinationStopName: `${selectedTrip.segment.destinationCity} (${selectedTrip.segment.destinationBoardingPoint})`,
            fareAmount: selectedTrip.segment.fareUsd,
            currency: 'USD',
            paymentMethod,
            status: 'HELD',
            holdExpiresAt,
            createdAt: new Date().toISOString(),
          });
        }

        const updated: BusDemoState = {
          ...current,
          tickets: [...heldTickets, ...current.tickets],
        };
        saveBusDemoState(updated);
        setDemoState(updated);

        let innbucksAuthCode: string | undefined;
        let innbucksDeepLink: string | undefined;
        let innbucksQrDataUrl: string | undefined;
        let instructions = `Check your phone (${payerPhone}) for the EcoCash USD payment prompt for $${totalAmount.toFixed(2)} USD.`;

        if (paymentMethod === 'INNBUCKS') {
          innbucksAuthCode = `INB${Math.floor(100000 + Math.random() * 900000)}`;
          innbucksDeepLink = `schinn.wbpycode://innbucks.co.zw?pymInnCode=${innbucksAuthCode}`;
          innbucksQrDataUrl = await generateScannableQrDataUrl(innbucksDeepLink, innbucksAuthCode);
          instructions = `Open InnBucks and authorize code ${innbucksAuthCode} to pay $${totalAmount.toFixed(2)} USD.`;
        }

        setPendingOrder({
          orderId,
          orderRef,
          method: paymentMethod,
          totalAmount,
          payerPhone,
          holdExpiresAt,
          instructions,
          innbucksAuthCode,
          innbucksDeepLink,
          innbucksQrDataUrl,
          tickets: heldTickets,
          isLocalPreview: true,
        });
      }
    } catch (err: any) {
      setCheckoutError(err?.response?.data?.message || err?.message || 'Could not hold seats.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmDummyPayment = async () => {
    if (!pendingOrder) return;
    setSubmitting(true);
    setCheckoutError(null);
    try {
      if (!pendingOrder.isLocalPreview) {
        const res = await apiClient.post(`/bus/orders/${pendingOrder.orderId}/confirm-dummy`);
        const liveTickets = res.data?.data?.tickets || [];
        setIssuedTickets(liveTickets);
        setPendingOrder(null);
      } else {
        const current = loadBusDemoState();
        const paidAt = new Date().toISOString();
        const tickets = current.tickets.map((t) =>
          t.orderId === pendingOrder.orderId ? { ...t, status: 'PAID' as const, paidAt } : t
        );
        const trips = current.trips.map((tr) =>
          selectedTrip && tr.id === selectedTrip.tripId
            ? { ...tr, manifestVersion: (tr.manifestVersion || 1) + 1 }
            : tr
        );
        const next = { ...current, tickets, trips };
        saveBusDemoState(next);
        setDemoState(next);
        setIssuedTickets(tickets.filter((t) => t.orderId === pendingOrder.orderId));
        setPendingOrder(null);
        setResults(computeLocalSearch(next, originCity, destinationCity, travelDate, passengersCount).trips);
      }
    } catch (err: any) {
      setCheckoutError(err?.response?.data?.message || 'Failed to confirm payment.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleFailDummyPayment = async () => {
    if (!pendingOrder) return;
    setSubmitting(true);
    try {
      if (!pendingOrder.isLocalPreview) {
        await apiClient.post(`/bus/orders/${pendingOrder.orderId}/fail-dummy`);
      } else {
        const current = loadBusDemoState();
        const tickets = current.tickets.map((t) =>
          t.orderId === pendingOrder.orderId ? { ...t, status: 'EXPIRED' as const } : t
        );
        const next = { ...current, tickets };
        saveBusDemoState(next);
        setDemoState(next);
        setResults(computeLocalSearch(next, originCity, destinationCity, travelDate, passengersCount).trips);
      }
      setPendingOrder(null);
      setCheckoutError('Payment cancelled. You can try again anytime.');
    } finally {
      setSubmitting(false);
    }
  };

  const popularPairs = useMemo(
    () => [
      { from: 'Harare', to: 'Bulawayo', note: '$15 Full Route' },
      { from: 'Harare', to: 'Kadoma', note: '$5 Short Stop' },
      { from: 'Kadoma', to: 'Bulawayo', note: '$12 Mid-Route' },
      { from: 'Harare', to: 'Mutare', note: '$12 Eastern' },
    ],
    []
  );

  return (
    <div className="min-h-screen bg-[#FAFCFB] flex flex-col text-[#0B192C]">
      <Navbar />

      {/* Hero Search Header */}
      <section className="pt-28 pb-10 bg-gradient-to-br from-[#0B192C] via-[#0E2A3A] to-[#007358] text-white">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-6">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div>
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/10 border border-white/20 text-emerald-300 text-[11px] font-bold uppercase tracking-wider mb-3">
                <Bus className="w-3.5 h-3.5" />
                <span>EcoCash USD &amp; InnBucks USD • Instant On-Board QR</span>
              </div>
              <h1 className="text-3xl sm:text-4xl font-display font-extrabold tracking-tight text-white">
                Buy Bus Tickets From Home, Scan on Board
              </h1>
              <p className="text-sm text-emerald-100/85 mt-1.5 max-w-2xl">
                Choose your boarding town and destination, pay with EcoCash USD or InnBucks USD, and get your QR bus ticket instantly.
              </p>
            </div>

            {isAuthenticated && (
              <Link
                href="/dashboard/tickets"
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/15 hover:bg-white/20 border border-white/25 text-white text-xs font-bold transition self-start md:self-auto"
              >
                <Ticket className="w-4 h-4 text-emerald-300" /> View My QR Tickets
              </Link>
            )}
          </div>

          {/* Search Form */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              runSearch(originCity, destinationCity, travelDate, passengersCount);
            }}
            className="bg-white text-[#0B192C] rounded-3xl p-4 sm:p-5 shadow-2xl border border-white/20 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3"
          >
            <div className="lg:col-span-3">
              <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1">
                Boarding Town
              </label>
              <select
                value={originCity}
                onChange={(e) => setOriginCity(e.target.value)}
                className="w-full h-11 px-3 rounded-xl border border-slate-200 bg-slate-50 text-sm font-bold focus:outline-none focus:ring-2 focus:ring-[#008767]"
              >
                {availableCities.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-3">
              <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1">
                Drop-off Town
              </label>
              <select
                value={destinationCity}
                onChange={(e) => setDestinationCity(e.target.value)}
                className="w-full h-11 px-3 rounded-xl border border-slate-200 bg-slate-50 text-sm font-bold focus:outline-none focus:ring-2 focus:ring-[#008767]"
              >
                {availableCities.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-3">
              <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1">
                Travel Date
              </label>
              <input
                type="date"
                min={todayIso(0)}
                value={travelDate}
                onChange={(e) => setTravelDate(e.target.value)}
                className="w-full h-11 px-3 rounded-xl border border-slate-200 bg-slate-50 text-sm font-bold focus:outline-none focus:ring-2 focus:ring-[#008767]"
              />
            </div>

            <div className="lg:col-span-1">
              <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1">
                Pax
              </label>
              <select
                value={passengersCount}
                onChange={(e) => setPassengersCount(Number(e.target.value))}
                className="w-full h-11 px-2.5 rounded-xl border border-slate-200 bg-slate-50 text-sm font-bold focus:outline-none focus:ring-2 focus:ring-[#008767]"
              >
                {[1, 2, 3, 4, 5, 6].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-2 flex items-end">
              <button
                type="submit"
                disabled={searching}
                className="w-full h-11 rounded-xl bg-[#008767] hover:bg-[#007358] text-white font-extrabold text-sm flex items-center justify-center gap-2 shadow-md transition"
              >
                {searching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                <span>Find Buses</span>
              </button>
            </div>
          </form>

          {/* Quick Corridor Chips */}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-emerald-200/80 font-semibold">Popular Routes:</span>
            {popularPairs.map((pair) => (
              <button
                key={`${pair.from}-${pair.to}`}
                type="button"
                onClick={() => {
                  setOriginCity(pair.from);
                  setDestinationCity(pair.to);
                  runSearch(pair.from, pair.to, travelDate, passengersCount);
                }}
                className="px-3 py-1 rounded-full bg-white/10 hover:bg-white/20 border border-white/15 text-white font-semibold transition"
              >
                {pair.from} → {pair.to} <span className="text-emerald-300">({pair.note})</span>
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Results List */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-10 space-y-5">
        {autoDateNotice && (
          <div className="px-4 py-3 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-semibold flex items-center justify-between gap-2">
            <span>{autoDateNotice}</span>
            <button type="button" onClick={() => setAutoDateNotice(null)} className="text-amber-700 hover:text-amber-950">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <div className="flex items-center justify-between">
          <h2 className="font-display font-extrabold text-lg text-[#0B192C]">
            {originCity} → {destinationCity} on {travelDate} ({results.length} departure{results.length === 1 ? '' : 's'})
          </h2>
        </div>

        {searching ? (
          <div className="py-16 flex justify-center">
            <Loader2 className="w-8 h-8 animate-spin text-[#008767]" />
          </div>
        ) : results.length === 0 ? (
          <div className="bg-white rounded-3xl border border-slate-200 p-10 text-center space-y-3">
            <Bus className="w-10 h-10 text-slate-300 mx-auto" />
            <h3 className="font-display font-bold text-base text-[#0B192C]">
              {departedCountForDate > 0
                ? `All departures for ${travelDate} have already left`
                : 'No matching departures found'}
            </h3>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {departedCountForDate > 0
                ? 'Online ticket sales close 15 minutes before boarding. Pick tomorrow or another upcoming date to book.'
                : 'Try one of the active corridor pairs above (e.g. Harare → Bulawayo, Harare → Kadoma, Kadoma → Bulawayo, or Harare → Mutare) or select another date.'}
            </p>
            {departedCountForDate > 0 && travelDate <= todayIso(0) && (
              <button
                type="button"
                onClick={() => {
                  const tomorrow = todayIso(1);
                  setTravelDate(tomorrow);
                  runSearch(originCity, destinationCity, tomorrow, passengersCount, false);
                }}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#008767] hover:bg-[#007358] text-white text-xs font-extrabold shadow-sm transition"
              >
                <Calendar className="w-4 h-4" /> View Tomorrow&apos;s Buses ({todayIso(1)})
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {results.map((trip) => {
              const totalPrice = trip.segment.fareUsd * passengersCount;
              return (
                <div
                  key={trip.tripId}
                  className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 shadow-sm hover:border-[#008767]/50 transition"
                >
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
                    {/* Left: Operator, Times, Corridor */}
                    <div className="space-y-3 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2.5 py-0.5 rounded-full bg-[#E6F4F1] text-[#008767] text-[11px] font-extrabold">
                          {trip.companyName}
                        </span>
                        <span className="text-xs font-mono font-bold text-slate-400">{trip.tripCode}</span>
                        <span className="text-xs text-slate-500">
                          • {trip.fleetNumber} {trip.busName}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-4">
                        <div>
                          <p className="text-xl font-display font-extrabold text-[#0B192C]">
                            {formatHarareTime(trip.segment.boardingTime)}
                          </p>
                          <p className="text-xs font-bold text-slate-700">{trip.segment.originCity}</p>
                          <p className="text-[11px] text-slate-400">{trip.segment.originBoardingPoint}</p>
                        </div>

                        <div className="flex items-center gap-2 text-slate-300">
                          <div className="w-8 sm:w-16 h-0.5 bg-slate-200" />
                          <ArrowRight className="w-4 h-4 text-[#008767]" />
                          <div className="w-8 sm:w-16 h-0.5 bg-slate-200" />
                        </div>

                        <div>
                          <p className="text-xl font-display font-extrabold text-[#0B192C]">
                            {formatHarareTime(trip.segment.estimatedArrivalTime)}
                          </p>
                          <p className="text-xs font-bold text-slate-700">{trip.segment.destinationCity}</p>
                          <p className="text-[11px] text-slate-400">{trip.segment.destinationBoardingPoint}</p>
                        </div>
                      </div>

                      {/* Corridor Stop Pills */}
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        {trip.stops.map((s) => {
                          const inLeg =
                            s.stopOrder >= trip.segment.originStopOrder &&
                            s.stopOrder <= trip.segment.destinationStopOrder;
                          return (
                            <span
                              key={s.id}
                              className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${
                                inLeg
                                  ? 'bg-[#0B192C] text-white'
                                  : 'bg-slate-100 text-slate-400'
                              }`}
                            >
                              {s.cityName}
                            </span>
                          );
                        })}
                      </div>
                    </div>

                    {/* Right: Capacity + Price + CTA */}
                    <div className="lg:w-64 lg:border-l lg:border-slate-100 lg:pl-6 flex flex-row lg:flex-col items-center lg:items-end justify-between gap-3">
                      <div className="lg:text-right">
                        <p className="text-2xl font-display font-extrabold text-[#0B192C]">
                          ${totalPrice.toFixed(2)}{' '}
                          <span className="text-xs font-bold text-slate-400">USD</span>
                        </p>
                        <p className="text-[11px] text-slate-500">
                          ${trip.segment.fareUsd.toFixed(2)} × {passengersCount} passenger{passengersCount > 1 ? 's' : ''}
                        </p>
                        <p className="text-xs font-bold text-[#008767] mt-1">
                          {trip.capacity.availableSeats} seat{trip.capacity.availableSeats === 1 ? '' : 's'} available
                        </p>
                      </div>

                      <button
                        type="button"
                        disabled={!trip.capacity.canBookRequestedQty}
                        onClick={() => openCheckout(trip)}
                        className="px-5 py-3 rounded-xl bg-[#008767] hover:bg-[#007358] disabled:bg-slate-300 text-white font-extrabold text-xs shadow-md transition inline-flex items-center gap-2"
                      >
                        {!isAuthenticated && <Lock className="w-3.5 h-3.5" />}
                        <span>
                          {!trip.capacity.canBookRequestedQty
                            ? 'Segment Full'
                            : isAuthenticated
                            ? 'Book with EcoCash / InnBucks'
                            : 'Sign In to Book'}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      {/* Checkout & Dummy Payment Simulator Modal */}
      {selectedTrip && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-3xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-6 border border-slate-200 shadow-2xl space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-[#E6F4F1] text-[#008767]">
                  {selectedTrip.companyName} • {selectedTrip.tripCode}
                </span>
                <h3 className="font-display font-extrabold text-xl text-[#0B192C] mt-1">
                  {selectedTrip.segment.originCity} → {selectedTrip.segment.destinationCity}
                </h3>
                <p className="text-xs text-slate-500">
                  {selectedTrip.serviceDate} • {passengerForms.length} ticket
                  {passengerForms.length > 1 ? 's' : ''} •{' '}
                  <strong className="text-[#008767]">
                    ${(selectedTrip.segment.fareUsd * passengerForms.length).toFixed(2)} USD
                  </strong>
                </p>
              </div>
              <button
                onClick={() => {
                  setSelectedTrip(null);
                  setPendingOrder(null);
                  setIssuedTickets(null);
                }}
              >
                <X className="w-5 h-5 text-slate-500" />
              </button>
            </div>

            {checkoutError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-semibold">
                {checkoutError}
              </div>
            )}

            {/* STEP A: Passenger Details & Payment Method */}
            {!pendingOrder && !issuedTickets && (
              <form onSubmit={handleInitiateOrder} className="space-y-4">
                <div className="space-y-2.5">
                  <p className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-[#008767]" /> Passenger Details
                  </p>
                  {passengerForms.map((pax, idx) => (
                    <div key={idx} className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                      <p className="text-[11px] font-extrabold text-[#0B192C]">Passenger #{idx + 1}</p>
                      <input
                        required
                        value={pax.passengerName}
                        onChange={(e) =>
                          setPassengerForms((prev) =>
                            prev.map((p, i) => (i === idx ? { ...p, passengerName: e.target.value } : p))
                          )
                        }
                        placeholder="Full Name"
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold"
                      />
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          value={pax.passengerPhone}
                          onChange={(e) =>
                            setPassengerForms((prev) =>
                              prev.map((p, i) => (i === idx ? { ...p, passengerPhone: e.target.value } : p))
                            )
                          }
                          placeholder="WhatsApp Phone (+263...)"
                          className="px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs"
                        />
                        <input
                          maxLength={4}
                          value={pax.passengerIdLast4}
                          onChange={(e) =>
                            setPassengerForms((prev) =>
                              prev.map((p, i) => (i === idx ? { ...p, passengerIdLast4: e.target.value } : p))
                            )
                          }
                          placeholder="ID Last 4 (Optional)"
                          className="px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-mono uppercase"
                        />
                      </div>
                    </div>
                  ))}
                </div>

                {/* Payment Method */}
                <div className="space-y-2">
                  <p className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                    <CreditCard className="w-3.5 h-3.5 text-[#008767]" /> Payment Method (USD)
                  </p>
                  <div className="grid grid-cols-2 gap-2.5">
                    {(['ECOCASH', 'INNBUCKS'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setPaymentMethod(m)}
                        className={`p-3 rounded-2xl border text-left transition ${
                          paymentMethod === m
                            ? 'bg-[#E6F4F1] border-[#008767] ring-1 ring-[#008767]'
                            : 'bg-white border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <p className="font-extrabold text-xs text-[#0B192C]">
                          {m === 'ECOCASH' ? 'EcoCash USD' : 'InnBucks USD'}
                        </p>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          {m === 'ECOCASH' ? 'Mobile PIN prompt' : 'InnBucks code & QR'}
                        </p>
                      </button>
                    ))}
                  </div>

                  <div className="relative">
                    <Smartphone className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      required
                      value={payerPhone}
                      onChange={(e) => setPayerPhone(e.target.value)}
                      placeholder={
                        paymentMethod === 'ECOCASH'
                          ? 'Econet 077 / 078 number (e.g. +263 77 123 4567)'
                          : 'Zimbabwe mobile number (077 / 078 / 071 / 073)'
                      }
                      className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-300 text-xs font-bold"
                    />
                  </div>
                  <p className="text-[11px] text-slate-500">
                    {paymentMethod === 'ECOCASH'
                      ? 'EcoCash USD requires an Econet 077 or 078 number.'
                      : 'InnBucks USD works with any Zimbabwe mobile number.'}
                  </p>
                </div>

                {/* Price Summary */}
                <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 text-xs flex items-center justify-between">
                  <span className="text-slate-600 font-semibold">
                    Total ({passengerForms.length} passenger{passengerForms.length > 1 ? 's' : ''})
                  </span>
                  <span className="font-extrabold text-sm text-[#0B192C]">
                    ${(selectedTrip.segment.fareUsd * passengerForms.length).toFixed(2)} USD
                  </span>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-3.5 rounded-xl bg-[#008767] hover:bg-[#007358] text-white font-extrabold text-xs shadow-md transition flex items-center justify-center gap-2"
                >
                  {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                  <span>
                    Pay ${(selectedTrip.segment.fareUsd * passengerForms.length).toFixed(2)} USD
                  </span>
                </button>
              </form>
            )}

            {/* STEP B: Payment Confirmation */}
            {pendingOrder && !issuedTickets && (
              <div className="space-y-4">
                <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-extrabold uppercase text-amber-800">
                      {pendingOrder.method === 'ECOCASH' ? 'EcoCash USD Payment' : 'InnBucks USD Payment'}
                    </span>
                    <span className="text-xs font-mono font-black text-amber-800 bg-white px-2.5 py-0.5 rounded-full border border-amber-300 flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5" />
                      {String(Math.floor(holdSecondsLeft / 60)).padStart(2, '0')}:
                      {String(holdSecondsLeft % 60).padStart(2, '0')}
                    </span>
                  </div>
                  <p className="text-xs text-amber-900 leading-relaxed">{pendingOrder.instructions}</p>
                  <p className="text-[11px] text-amber-700/90 font-medium">
                    Waiting for payment confirmation...
                  </p>
                </div>

                {pendingOrder.method === 'INNBUCKS' && pendingOrder.innbucksAuthCode && (
                  <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col items-center text-center space-y-2.5">
                    {pendingOrder.innbucksQrDataUrl && (
                      <img
                        src={pendingOrder.innbucksQrDataUrl}
                        alt="InnBucks Authorization QR"
                        className="w-36 h-36 rounded-xl bg-white p-2 border border-slate-200"
                      />
                    )}
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-base font-black tracking-wider text-[#0B192C]">
                        {pendingOrder.innbucksAuthCode}
                      </span>
                      <button
                        type="button"
                        onClick={() => navigator.clipboard?.writeText(pendingOrder.innbucksAuthCode || '')}
                        className="p-1.5 rounded-lg bg-white border border-slate-200 hover:border-[#008767]"
                        title="Copy InnBucks Code"
                      >
                        <Copy className="w-3.5 h-3.5 text-slate-600" />
                      </button>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Scan in your InnBucks app or enter the code above
                    </p>
                  </div>
                )}

                <div className="space-y-2">
                  <button
                    type="button"
                    disabled={submitting || retryingPayment}
                    onClick={handleConfirmDummyPayment}
                    className="w-full py-3.5 rounded-xl bg-[#008767] hover:bg-[#007358] text-white font-extrabold text-xs shadow-md flex items-center justify-center gap-2"
                  >
                    {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                    <span>Complete Payment</span>
                  </button>

                  <button
                    type="button"
                    disabled={submitting || retryingPayment}
                    onClick={async () => {
                      if (!pendingOrder) return;
                      const altMethod: 'ECOCASH' | 'INNBUCKS' =
                        pendingOrder.method === 'ECOCASH' ? 'INNBUCKS' : 'ECOCASH';
                      const phoneErr = validateClientMobilePhone(pendingOrder.payerPhone, altMethod);
                      if (phoneErr) {
                        setCheckoutError(phoneErr);
                        return;
                      }
                      setCheckoutError(null);
                      setRetryingPayment(true);
                      try {
                        if (!pendingOrder.isLocalPreview) {
                          const res = await apiClient.post(`/bus/orders/${pendingOrder.orderId}/retry-payment`, {
                            paymentMethod: altMethod,
                            payerPhone: pendingOrder.payerPhone,
                          });
                          const d = res.data?.data;
                          setPendingOrder({
                            ...pendingOrder,
                            method: altMethod,
                            holdExpiresAt: d.order.holdExpiresAt,
                            instructions: d.payment.instructions,
                            innbucksAuthCode: d.payment.innbucksAuthCode,
                            innbucksDeepLink: d.payment.innbucksDeepLink,
                            innbucksQrDataUrl: d.payment.innbucksQrDataUrl,
                          });
                        } else {
                          const nextHold = new Date(Date.now() + 10 * 60_000).toISOString();
                          if (altMethod === 'INNBUCKS') {
                            const code = `INB${Math.floor(100000 + Math.random() * 900000)}`;
                            const qr = await generateScannableQrDataUrl(`schinn.wbpycode://innbucks.co.zw?pymInnCode=${code}`, code);
                            setPendingOrder({
                              ...pendingOrder,
                              method: 'INNBUCKS',
                              holdExpiresAt: nextHold,
                              innbucksAuthCode: code,
                              innbucksQrDataUrl: qr,
                              instructions: `Open InnBucks and enter code ${code} to pay $${pendingOrder.totalAmount.toFixed(2)} USD.`,
                            });
                          } else {
                            setPendingOrder({
                              ...pendingOrder,
                              method: 'ECOCASH',
                              holdExpiresAt: nextHold,
                              innbucksAuthCode: undefined,
                              innbucksQrDataUrl: undefined,
                              instructions: `Check your phone (${pendingOrder.payerPhone}) for the EcoCash USD payment prompt for $${pendingOrder.totalAmount.toFixed(2)} USD.`,
                            });
                          }
                        }
                      } catch (err: any) {
                        setCheckoutError(err?.response?.data?.message || err?.message || 'Could not switch payment method.');
                      } finally {
                        setRetryingPayment(false);
                      }
                    }}
                    className="w-full py-2.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[#0B192C] font-bold text-xs"
                  >
                    {retryingPayment
                      ? 'Switching payment method...'
                      : pendingOrder.method === 'ECOCASH'
                      ? 'Didn’t get prompt? Switch to InnBucks USD'
                      : 'Switch to EcoCash USD instead'}
                  </button>

                  <button
                    type="button"
                    disabled={submitting || retryingPayment}
                    onClick={handleFailDummyPayment}
                    className="w-full py-2.5 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-600 font-bold text-xs"
                  >
                    Cancel Payment
                  </button>
                </div>
              </div>
            )}

            {/* STEP C: Issued Tickets */}
            {issuedTickets && (
              <div className="space-y-4">
                <div className="p-4 rounded-2xl bg-[#E6F4F1] border border-[#B2E3D8] flex items-center gap-3">
                  <CheckCircle2 className="w-7 h-7 text-[#008767] shrink-0" />
                  <div>
                    <p className="font-extrabold text-sm text-[#0B192C]">
                      Booking Confirmed — {issuedTickets.length} Ticket{issuedTickets.length > 1 ? 's' : ''} Ready!
                    </p>
                    <p className="text-xs text-slate-600">
                      Show your QR ticket or ticket code to the conductor when boarding.
                    </p>
                  </div>
                </div>

                <div className="space-y-3">
                  {issuedTickets.map((t) => (
                    <div
                      key={t.id}
                      className="p-4 rounded-2xl bg-slate-50 border border-slate-200 flex items-center gap-4"
                    >
                      {t.qrCodeDataUrl && (
                        <img
                          src={t.qrCodeDataUrl}
                          alt={`QR ${t.ticketCode}`}
                          className="w-24 h-24 rounded-xl bg-white p-1.5 border border-slate-200 shrink-0"
                        />
                      )}
                      <div className="text-xs space-y-1 min-w-0">
                        <p className="font-extrabold text-sm text-[#0B192C] truncate">{t.passengerName}</p>
                        <p className="font-mono font-black text-[#008767] text-sm">{t.ticketCode}</p>
                        <p className="text-slate-600 flex items-center gap-1">
                          <MapPin className="w-3 h-3 text-[#008767] shrink-0" />
                          <span className="truncate">
                            {t.originStopName} → {t.destinationStopName}
                          </span>
                        </p>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <Link
                    href="/dashboard/tickets"
                    className="py-3 rounded-xl bg-[#0B192C] hover:bg-slate-800 text-white font-extrabold text-xs text-center inline-flex items-center justify-center gap-1.5"
                  >
                    <QrCode className="w-4 h-4 text-emerald-400" /> Open Ticket Wallet
                  </Link>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedTrip(null);
                      setIssuedTickets(null);
                    }}
                    className="py-3 rounded-xl border border-slate-200 text-slate-700 font-bold text-xs hover:bg-slate-50"
                  >
                    Done
                  </button>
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
