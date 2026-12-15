/**
 * Famba Bus Ticketing — Client Types, Segment-Aware Capacity Helper & Local Preview Store
 *
 * Keeps /buses, /dashboard/tickets, /bus-ops, and /bus/scanner fully interactive
 * in local preview mode when the Express/PostgreSQL backend is offline (HTTP 503),
 * mirroring the exact API domain contracts (DEC-01 .. DEC-13).
 */

export interface BusRecord {
  id: string;
  fleetNumber: string;
  registrationNumber: string;
  name: string;
  totalCapacity: number;
  defaultOnlineSeatCap: number;
  amenities: string[];
  isActive: boolean;
}

export interface BusRouteStopRecord {
  id: string;
  stopOrder: number;
  cityName: string;
  boardingPoint: string;
  offsetMinutes: number;
  canBoard: boolean;
  canAlight: boolean;
}

export interface BusRouteFareRecord {
  id: string;
  originStopId: string;
  destinationStopId: string;
  fareAmount: number;
  currency: string;
  isActive: boolean;
}

export interface BusRouteRecord {
  id: string;
  code: string;
  name: string;
  reverseRouteId?: string | null;
  isActive: boolean;
  stops: BusRouteStopRecord[];
  fares: BusRouteFareRecord[];
}

export interface BusConductorRecord {
  id: string; // BusStaff.id
  userId: string;
  employeeCode: string | null;
  isActive: boolean;
  user: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
    phone?: string | null;
    status: string;
  };
}

export interface BusScheduleExceptionRecord {
  id: string;
  exceptionDate: string; // YYYY-MM-DD
  type: 'SKIP' | 'OVERRIDE_BUS' | 'OVERRIDE_TIME' | 'OVERRIDE_CAP' | 'OVERRIDE_CONDUCTOR';
  overrideBusId?: string | null;
  overrideDepartureTimeLocal?: string | null;
  overrideOnlineSeatCap?: number | null;
  overrideConductorId?: string | null;
  reason?: string | null;
}

export interface BusScheduleRuleRecord {
  id: string;
  name: string;
  routeId: string;
  busId: string;
  defaultConductorId?: string | null;
  departureTimeLocal: string; // HH:mm
  recurrenceType: 'DAILY' | 'WEEKLY' | 'SPECIFIC_DAYS';
  daysOfWeek: number[]; // 1=Mon..7=Sun
  effectiveFrom: string;
  effectiveUntil?: string | null;
  horizonDays: number;
  onlineSeatCapOverride?: number | null;
  returnMode?: 'ONE_WAY' | 'SAME_DAY_RETURN' | 'NEXT_DAY_RETURN';
  returnRouteId?: string | null;
  returnDepartureTimeLocal?: string | null;
  turnaroundMinutes?: number;
  isActive: boolean;
  exceptions: BusScheduleExceptionRecord[];
}

export interface BusTripRecord {
  id: string;
  tripCode: string;
  companyId: string;
  companyName: string;
  routeId: string;
  busId: string;
  scheduleRuleId?: string | null;
  serviceDate: string; // YYYY-MM-DD
  legDirection?: 'OUTBOUND' | 'RETURN';
  pairedTripId?: string | null;
  departureTime: string;
  estimatedArrivalTime: string;
  totalCapacity: number;
  onlineSeatCap: number;
  status: 'SCHEDULED' | 'BOARDING' | 'DEPARTED' | 'COMPLETED' | 'CANCELLED';
  manifestVersion: number;
  assignedConductorStaffIds: string[];
}

export interface BusTicketRecord {
  id: string;
  orderId: string;
  orderRef: string;
  tripId: string;
  tripCode: string;
  routeName: string;
  companyName: string;
  busName: string;
  fleetNumber: string;
  departureTime: string;
  estimatedArrivalTime?: string | null;
  tripStatus?: 'SCHEDULED' | 'BOARDING' | 'DEPARTED' | 'COMPLETED' | 'CANCELLED';
  serviceDate: string;
  buyerUserId: string;
  ticketCode: string;
  qrToken: string;
  qrCodeDataUrl: string;
  passengerName: string;
  passengerPhone: string;
  passengerIdLast4?: string | null;
  originStopId: string;
  destinationStopId: string;
  originStopOrder: number;
  destinationStopOrder: number;
  originStopName: string;
  destinationStopName: string;
  fareAmount: number;
  currency: string;
  paymentMethod: 'ECOCASH' | 'INNBUCKS';
  status: 'HELD' | 'PAID' | 'BOARDED' | 'ALIGHTED' | 'CANCELLED' | 'EXPIRED' | 'REFUNDED';
  holdExpiresAt: string;
  paidAt?: string | null;
  boardedAt?: string | null;
  boardedStopName?: string | null;
  rescheduledFromTicketId?: string | null;
  rescheduleCount?: number;
  refundEligible?: boolean;
  refundReason?: string | null;
  refundStatus?: 'PENDING' | 'PAID' | null;
  refundPayoutRef?: string | null;
  refundPaidAt?: string | null;
  createdAt: string;
}

export interface BusPaymentConfigPreview {
  mode: 'SANDBOX' | 'LIVE';
  paynowIntegrationIdMasked: string | null;
  paynowKeyConfigured: boolean;
  paynowKeyLast4: string | null;
  currency: 'USD';
  platformFeeFlatUsd: number;
  platformFeePct: number;
  feePayer: 'PASSENGER' | 'OPERATOR';
  seatHoldMinutes: number;
  rescheduleCutoffMinutes: number;
  webhookUrl: string;
}

export interface BusScanLogRecord {
  id: string;
  tripId: string;
  ticketId?: string | null;
  scannedCode: string;
  scannedByName: string;
  result:
    | 'VALID_BOARDED'
    | 'ALREADY_BOARDED'
    | 'WRONG_TRIP'
    | 'UNPAID_OR_EXPIRED'
    | 'CANCELLED'
    | 'INVALID_SIGNATURE'
    | 'NOT_FOUND';
  scannedAt: string;
  wasOffline: boolean;
  stopName?: string;
  notes?: string;
}

export interface BusDemoState {
  company: { id: string; name: string; phone: string };
  paymentConfig: BusPaymentConfigPreview;
  buses: BusRecord[];
  routes: BusRouteRecord[];
  conductors: BusConductorRecord[];
  scheduleRules: BusScheduleRuleRecord[];
  trips: BusTripRecord[];
  tickets: BusTicketRecord[];
  scanLogs: BusScanLogRecord[];
}

const STORAGE_KEY = 'famba_bus_ticketing_preview_v2';
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export const BOOKING_CUTOFF_MINUTES = 15;

/**
 * Returns YYYY-MM-DD in Africa/Harare (CAT / UTC+02:00) so Zimbabwe bus service dates
 * stay accurate even if the buyer is abroad (UK, SA, India, US).
 */
export function todayHarareIso(offsetDays = 0): string {
  const shifted = new Date(Date.now() + offsetDays * 86_400_000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Harare',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(shifted);
  const y = parts.find((p) => p.type === 'year')?.value || String(shifted.getUTCFullYear());
  const m = parts.find((p) => p.type === 'month')?.value || String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = parts.find((p) => p.type === 'day')?.value || String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function todayIso(offsetDays = 0): string {
  return todayHarareIso(offsetDays);
}

/**
 * Formats any departure/arrival ISO timestamp strictly in Africa/Harare (CAT) time
 * so 06:00 AM CAT never displays as 09:30 AM on a viewer's foreign-timezone laptop.
 */
export function formatHarareTime(isoOrDate: string | Date): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return '';
  const t = d.toLocaleTimeString('en-US', {
    timeZone: 'Africa/Harare',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  return `${t} CAT`;
}

/**
 * Stop-aware booking cutoff: returns true only if the bus has not yet departed
 * (nor crossed the 15-minute online boarding cutoff) at the passenger's boarding stop.
 */
export function isSegmentBookable(
  departureTimeIso: string,
  originOffsetMinutes = 0,
  nowMs = Date.now()
): boolean {
  const depMs = new Date(departureTimeIso).getTime();
  if (Number.isNaN(depMs)) return false;
  const boardingMs = depMs + (Number(originOffsetMinutes) || 0) * 60_000;
  return nowMs < boardingMs - BOOKING_CUTOFF_MINUTES * 60_000;
}

export function generateDemoTicketCode(): string {
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return `FMB-${out}`;
}

export function buildDemoSignedToken(payload: {
  t: string;
  tr: string;
  c: string;
  o: number;
  d: number;
}): string {
  const json = JSON.stringify(payload);
  const b64 =
    typeof window !== 'undefined'
      ? btoa(unescape(encodeURIComponent(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
      : Buffer.from(json, 'utf8').toString('base64url');
  // Deterministic preview signature tag (server uses HMAC-SHA256)
  let hash = 2166136261;
  const raw = `FMB1.${b64}.PREVIEW_KEY`;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const sig = Math.abs(hash).toString(36).padStart(10, 'x');
  return `FMB1.${b64}.${sig}`;
}

export function verifyDemoSignedToken(token: string): {
  valid: boolean;
  payload?: { t: string; tr: string; c: string; o: number; d: number };
} {
  if (!token || !token.startsWith('FMB1.')) return { valid: false };
  const parts = token.trim().split('.');
  if (parts.length !== 3) return { valid: false };
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json =
      typeof window !== 'undefined'
        ? decodeURIComponent(escape(atob(b64)))
        : Buffer.from(b64, 'base64').toString('utf8');
    const payload = JSON.parse(json);
    const expected = buildDemoSignedToken(payload);
    if (expected !== token.trim()) return { valid: false };
    return { valid: true, payload };
  } catch {
    return { valid: false };
  }
}

export function buildDeterministicQrSvg(text: string, label: string): string {
  // Deterministic high-contrast matrix SVG fallback if canvas QR isn't available
  let seed = 0;
  for (let i = 0; i < text.length; i++) {
    seed = (seed * 31 + text.charCodeAt(i)) % 1000003;
  }
  const rects: string[] = [];
  const size = 15;
  const cell = 8;
  const pad = 16;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const inTL = r < 4 && c < 4;
      const inTR = r < 4 && c >= size - 4;
      const inBL = r >= size - 4 && c < 4;
      if (inTL || inTR || inBL) continue;
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      if (seed % 2 === 0) {
        rects.push(`<rect x="${pad + c * cell}" y="${pad + r * cell}" width="${cell}" height="${cell}" fill="#0B192C"/>`);
      }
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="174" viewBox="0 0 160 174"><rect width="160" height="174" fill="#fff"/><rect x="16" y="16" width="32" height="32" fill="#0B192C"/><rect x="22" y="22" width="20" height="20" fill="#fff"/><rect x="26" y="26" width="12" height="12" fill="#008767"/><rect x="104" y="16" width="32" height="32" fill="#0B192C"/><rect x="110" y="22" width="20" height="20" fill="#fff"/><rect x="114" y="26" width="12" height="12" fill="#008767"/><rect x="16" y="104" width="32" height="32" fill="#0B192C"/><rect x="22" y="110" width="20" height="20" fill="#fff"/><rect x="26" y="114" width="12" height="12" fill="#008767"/>${rects.join('')}<text x="80" y="164" font-family="monospace" font-size="10" font-weight="bold" text-anchor="middle" fill="#0B192C">${label}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/**
 * Generates a genuinely scannable QR PNG Data URL via `qrcode` when available,
 * falling back to our deterministic SVG seal.
 */
export async function generateScannableQrDataUrl(text: string, label: string): Promise<string> {
  try {
    const QRCode = (await import('qrcode')).default;
    return await QRCode.toDataURL(text, {
      width: 280,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#0B192C', light: '#FFFFFF' },
    });
  } catch {
    return buildDeterministicQrSvg(text, label);
  }
}

export function computeSegmentCapacity(
  onlineSeatCap: number,
  tickets: Array<{
    originStopOrder: number;
    destinationStopOrder: number;
    status: string;
    holdExpiresAt?: string;
  }>,
  originOrder: number,
  destOrder: number
): { availableSeats: number; maxOccupied: number } {
  const now = Date.now();
  let maxOccupied = 0;
  for (let leg = originOrder; leg < destOrder; leg++) {
    let count = 0;
    for (const t of tickets) {
      const counted =
        t.status === 'PAID' ||
        t.status === 'BOARDED' ||
        (t.status === 'HELD' && (!t.holdExpiresAt || new Date(t.holdExpiresAt).getTime() > now));
      if (!counted) continue;
      if (t.originStopOrder <= leg && t.destinationStopOrder > leg) {
        count++;
      }
    }
    if (count > maxOccupied) maxOccupied = count;
  }
  return {
    maxOccupied,
    availableSeats: Math.max(0, onlineSeatCap - maxOccupied),
  };
}

export function hhmmToMinutesLocal(hhmm: string): number {
  const [h = '06', m = '00'] = (hhmm || '06:00').split(':');
  return (Math.min(23, Math.max(0, parseInt(h, 10) || 0)) * 60) + Math.min(59, Math.max(0, parseInt(m, 10) || 0));
}

export function minutesToHhmmLocal(totalMinutes: number): string {
  const clamped = ((totalMinutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(clamped / 60)).padStart(2, '0')}:${String(clamped % 60).padStart(2, '0')}`;
}

export function addDaysToIso(isoDate: string, days: number): string {
  const d = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function validatePreviewTurnaround(
  outboundHhmm: string,
  routeDurationMinutes: number,
  returnHhmm: string,
  minBufferMinutes = 60
): { ok: boolean; earliestReturnHhmm: string; estimatedArrivalHhmm: string; reason?: string } {
  const outMin = hhmmToMinutesLocal(outboundHhmm);
  const retMin = hhmmToMinutesLocal(returnHhmm);
  const duration = Math.max(30, routeDurationMinutes || 180);
  const buffer = Math.max(15, minBufferMinutes || 60);
  const arrivalMin = outMin + duration;
  const earliestMin = arrivalMin + buffer;
  const estimatedArrivalHhmm = minutesToHhmmLocal(arrivalMin);

  if (earliestMin >= 1440) {
    return {
      ok: false,
      earliestReturnHhmm: '23:30',
      estimatedArrivalHhmm,
      reason: `Arrives ~${estimatedArrivalHhmm} + ${buffer}m turnaround goes past midnight. Use Next-Day Return instead.`,
    };
  }

  const earliestReturnHhmm = minutesToHhmmLocal(earliestMin);
  if (retMin < earliestMin) {
    return {
      ok: false,
      earliestReturnHhmm,
      estimatedArrivalHhmm,
      reason: `Bus arrives around ${estimatedArrivalHhmm}. Earliest safe same-day return (${buffer}m turnaround) is ${earliestReturnHhmm}.`,
    };
  }

  return { ok: true, earliestReturnHhmm, estimatedArrivalHhmm };
}

export function buildReverseRouteRecord(route: BusRouteRecord): BusRouteRecord {
  const revId = `${route.id}-rev`;
  const reversed = [...route.stops].reverse();
  const maxOffset = route.stops.reduce((m, s) => Math.max(m, s.offsetMinutes), 0);
  const stops: BusRouteStopRecord[] = reversed.map((s, idx) => ({
    id: `st-${revId}-${idx}`,
    stopOrder: idx,
    cityName: s.cityName,
    boardingPoint: s.boardingPoint,
    offsetMinutes: Math.max(0, maxOffset - s.offsetMinutes),
    canBoard: idx < reversed.length - 1,
    canAlight: idx > 0,
  }));

  const origIndexById = new Map(route.stops.map((s, i) => [s.id, i]));
  const n = route.stops.length;
  const fares: BusRouteFareRecord[] = [];
  route.fares.forEach((f, idx) => {
    const oi = origIndexById.get(f.originStopId);
    const di = origIndexById.get(f.destinationStopId);
    if (oi === undefined || di === undefined || di <= oi) return;
    const revOrig = stops[n - 1 - di];
    const revDest = stops[n - 1 - oi];
    if (!revOrig || !revDest) return;
    fares.push({
      id: `fare-${revId}-${idx}`,
      originStopId: revOrig.id,
      destinationStopId: revDest.id,
      fareAmount: f.fareAmount,
      currency: f.currency || 'USD',
      isActive: f.isActive,
    });
  });

  const codeParts = route.code.split('-');
  const revCode =
    codeParts.length === 2 && codeParts[0] !== codeParts[1]
      ? `${codeParts[1]}-${codeParts[0]}`
      : `${route.code}-REV`;

  return {
    id: revId,
    code: revCode,
    name: `${stops[0].cityName} → ${stops[stops.length - 1].cityName}`,
    reverseRouteId: route.id,
    isActive: route.isActive,
    stops,
    fares,
  };
}

export function materializePreviewRule(
  state: BusDemoState,
  rule: BusScheduleRuleRecord
): BusTripRecord[] {
  if (!rule.isActive) return [];
  const route = state.routes.find((r) => r.id === rule.routeId);
  const bus = state.buses.find((b) => b.id === rule.busId);
  if (!route || !bus || !route.isActive) return [];

  const returnMode = rule.returnMode || 'ONE_WAY';
  const returnRoute =
    returnMode !== 'ONE_WAY' && rule.returnRouteId
      ? state.routes.find((r) => r.id === rule.returnRouteId && r.isActive) || null
      : null;

  const maxOffset = route.stops.reduce((m, s) => Math.max(m, s.offsetMinutes), 0) || 240;
  const retMaxOffset = returnRoute
    ? returnRoute.stops.reduce((m, s) => Math.max(m, s.offsetMinutes), 0) || 240
    : 240;

  const exMap = new Map(rule.exceptions.map((e) => [e.exceptionDate, e]));
  const horizon = Math.min(30, Math.max(1, rule.horizonDays || 14));
  const created: BusTripRecord[] = [];

  for (let offset = 0; offset <= horizon; offset++) {
    const iso = todayIso(offset);
    if (iso < rule.effectiveFrom) continue;
    if (rule.effectiveUntil && iso > rule.effectiveUntil) continue;

    const d = new Date(`${iso}T00:00:00Z`);
    const jsDay = d.getUTCDay();
    const isoWeekday = jsDay === 0 ? 7 : jsDay;

    if (rule.recurrenceType === 'WEEKLY' && !rule.daysOfWeek.includes(isoWeekday)) continue;

    const ex = exMap.get(iso);
    if (ex?.type === 'SKIP') continue;

    const existsOutbound = state.trips.find(
      (t) => t.scheduleRuleId === rule.id && t.serviceDate === iso && (t.legDirection || 'OUTBOUND') === 'OUTBOUND'
    );
    if (existsOutbound) continue;

    const effBus =
      ex?.type === 'OVERRIDE_BUS' && ex.overrideBusId
        ? state.buses.find((b) => b.id === ex.overrideBusId) || bus
        : bus;
    const effTime =
      ex?.type === 'OVERRIDE_TIME' && ex.overrideDepartureTimeLocal
        ? ex.overrideDepartureTimeLocal
        : rule.departureTimeLocal;
    const effCap =
      ex?.type === 'OVERRIDE_CAP' && ex.overrideOnlineSeatCap
        ? ex.overrideOnlineSeatCap
        : rule.onlineSeatCapOverride || effBus.defaultOnlineSeatCap;
    const effConductor =
      ex?.type === 'OVERRIDE_CONDUCTOR' && ex.overrideConductorId
        ? ex.overrideConductorId
        : rule.defaultConductorId;

    const dep = new Date(`${iso}T${effTime}:00+02:00`);
    const arr = new Date(dep.getTime() + maxOffset * 60_000);
    const code = `FMB-${iso.replace(/-/g, '').slice(2)}-${effTime.replace(':', '')}-${route.code.replace(/[^A-Z0-9]/gi, '').slice(0, 6)}`;
    const outboundId = `trip-${rule.id}-${iso}`;

    let returnTrip: BusTripRecord | null = null;
    if (returnRoute && rule.returnDepartureTimeLocal) {
      const retIso = returnMode === 'NEXT_DAY_RETURN' ? addDaysToIso(iso, 1) : iso;
      const retDep = new Date(`${retIso}T${rule.returnDepartureTimeLocal}:00+02:00`);
      const retArr = new Date(retDep.getTime() + retMaxOffset * 60_000);
      const retCode = `FMB-${retIso.replace(/-/g, '').slice(2)}-${rule.returnDepartureTimeLocal.replace(':', '')}-${returnRoute.code.replace(/[^A-Z0-9]/gi, '').slice(0, 6)}R`;
      const returnId = `trip-${rule.id}-${retIso}-ret`;

      returnTrip = {
        id: returnId,
        tripCode: retCode,
        companyId: state.company.id,
        companyName: state.company.name,
        routeId: returnRoute.id,
        busId: effBus.id,
        scheduleRuleId: rule.id,
        serviceDate: retIso,
        legDirection: 'RETURN',
        pairedTripId: outboundId,
        departureTime: retDep.toISOString(),
        estimatedArrivalTime: retArr.toISOString(),
        totalCapacity: effBus.totalCapacity,
        onlineSeatCap: Math.min(effBus.totalCapacity, effCap),
        status: 'SCHEDULED',
        manifestVersion: 1,
        assignedConductorStaffIds: effConductor ? [effConductor] : [],
      };
    }

    created.push({
      id: outboundId,
      tripCode: code,
      companyId: state.company.id,
      companyName: state.company.name,
      routeId: route.id,
      busId: effBus.id,
      scheduleRuleId: rule.id,
      serviceDate: iso,
      legDirection: 'OUTBOUND',
      pairedTripId: returnTrip ? returnTrip.id : null,
      departureTime: dep.toISOString(),
      estimatedArrivalTime: arr.toISOString(),
      totalCapacity: effBus.totalCapacity,
      onlineSeatCap: Math.min(effBus.totalCapacity, effCap),
      status: offset === 0 ? 'BOARDING' : 'SCHEDULED',
      manifestVersion: 1,
      assignedConductorStaffIds: effConductor ? [effConductor] : [],
    });

    if (returnTrip) {
      created.push(returnTrip);
    }
  }

  return created;
}

function buildInitialDemoState(): BusDemoState {
  const today = todayIso(0);

  const buses: BusRecord[] = [
    {
      id: 'bus-1',
      fleetNumber: 'ZX-01',
      registrationNumber: 'AFZ 4821',
      name: 'Scania Marcopolo G7 (65-Seater)',
      totalCapacity: 65,
      defaultOnlineSeatCap: 45,
      amenities: ['Air Conditioning', 'USB Charging', 'Luggage Bay', 'Reclining Seats'],
      isActive: true,
    },
    {
      id: 'bus-2',
      fleetNumber: 'ZX-02',
      registrationNumber: 'AGD 7710',
      name: 'Yutong Luxury Liner (50-Seater)',
      totalCapacity: 50,
      defaultOnlineSeatCap: 35,
      amenities: ['Air Conditioning', 'WiFi', 'USB Charging', 'Overhead Racks'],
      isActive: true,
    },
  ];

  const hreByoStops: BusRouteStopRecord[] = [
    { id: 'st-hb-0', stopOrder: 0, cityName: 'Harare', boardingPoint: 'Roadport Terminal', offsetMinutes: 0, canBoard: true, canAlight: false },
    { id: 'st-hb-1', stopOrder: 1, cityName: 'Kadoma', boardingPoint: 'Kadoma Total Garage', offsetMinutes: 115, canBoard: true, canAlight: true },
    { id: 'st-hb-2', stopOrder: 2, cityName: 'Kwekwe', boardingPoint: 'Kwekwe Main Rank', offsetMinutes: 175, canBoard: true, canAlight: true },
    { id: 'st-hb-3', stopOrder: 3, cityName: 'Gweru', boardingPoint: 'Gweru Kudzanayi Terminus', offsetMinutes: 230, canBoard: true, canAlight: true },
    { id: 'st-hb-4', stopOrder: 4, cityName: 'Bulawayo', boardingPoint: 'Renkini / City Hall Drop', offsetMinutes: 360, canBoard: false, canAlight: true },
  ];

  const hreByoFares: BusRouteFareRecord[] = [
    { id: 'f-01', originStopId: 'st-hb-0', destinationStopId: 'st-hb-1', fareAmount: 5, currency: 'USD', isActive: true },
    { id: 'f-02', originStopId: 'st-hb-0', destinationStopId: 'st-hb-2', fareAmount: 8, currency: 'USD', isActive: true },
    { id: 'f-03', originStopId: 'st-hb-0', destinationStopId: 'st-hb-3', fareAmount: 10, currency: 'USD', isActive: true },
    { id: 'f-04', originStopId: 'st-hb-0', destinationStopId: 'st-hb-4', fareAmount: 15, currency: 'USD', isActive: true },
    { id: 'f-12', originStopId: 'st-hb-1', destinationStopId: 'st-hb-2', fareAmount: 4, currency: 'USD', isActive: true },
    { id: 'f-13', originStopId: 'st-hb-1', destinationStopId: 'st-hb-3', fareAmount: 7, currency: 'USD', isActive: true },
    { id: 'f-14', originStopId: 'st-hb-1', destinationStopId: 'st-hb-4', fareAmount: 12, currency: 'USD', isActive: true },
    { id: 'f-23', originStopId: 'st-hb-2', destinationStopId: 'st-hb-3', fareAmount: 4, currency: 'USD', isActive: true },
    { id: 'f-24', originStopId: 'st-hb-2', destinationStopId: 'st-hb-4', fareAmount: 9, currency: 'USD', isActive: true },
    { id: 'f-34', originStopId: 'st-hb-3', destinationStopId: 'st-hb-4', fareAmount: 6, currency: 'USD', isActive: true },
  ];

  const hreMutStops: BusRouteStopRecord[] = [
    { id: 'st-hm-0', stopOrder: 0, cityName: 'Harare', boardingPoint: 'Roadport Terminal', offsetMinutes: 0, canBoard: true, canAlight: false },
    { id: 'st-hm-1', stopOrder: 1, cityName: 'Marondera', boardingPoint: 'Marondera Highway Lay-by', offsetMinutes: 70, canBoard: true, canAlight: true },
    { id: 'st-hm-2', stopOrder: 2, cityName: 'Rusape', boardingPoint: 'Rusape Bus Terminus', offsetMinutes: 155, canBoard: true, canAlight: true },
    { id: 'st-hm-3', stopOrder: 3, cityName: 'Mutare', boardingPoint: 'Mutare Sakubva / CBD', offsetMinutes: 235, canBoard: false, canAlight: true },
  ];

  const hreMutFares: BusRouteFareRecord[] = [
    { id: 'fm-01', originStopId: 'st-hm-0', destinationStopId: 'st-hm-1', fareAmount: 4, currency: 'USD', isActive: true },
    { id: 'fm-02', originStopId: 'st-hm-0', destinationStopId: 'st-hm-2', fareAmount: 8, currency: 'USD', isActive: true },
    { id: 'fm-03', originStopId: 'st-hm-0', destinationStopId: 'st-hm-3', fareAmount: 12, currency: 'USD', isActive: true },
    { id: 'fm-12', originStopId: 'st-hm-1', destinationStopId: 'st-hm-2', fareAmount: 5, currency: 'USD', isActive: true },
    { id: 'fm-13', originStopId: 'st-hm-1', destinationStopId: 'st-hm-3', fareAmount: 9, currency: 'USD', isActive: true },
    { id: 'fm-23', originStopId: 'st-hm-2', destinationStopId: 'st-hm-3', fareAmount: 5, currency: 'USD', isActive: true },
  ];

  const conductors: BusConductorRecord[] = [
    {
      id: 'staff-cond-1',
      userId: 'demo-bus-conductor-1',
      employeeCode: 'COND-01',
      isActive: true,
      user: {
        id: 'demo-bus-conductor-1',
        firstName: 'Tapiwa',
        lastName: 'Ndlovu',
        email: 'conductor.tapiwa@famba.co.zw',
        phone: '+263 77 412 9088',
        status: 'ACTIVE',
      },
    },
    {
      id: 'staff-cond-2',
      userId: 'demo-bus-conductor-2',
      employeeCode: 'COND-02',
      isActive: true,
      user: {
        id: 'demo-bus-conductor-2',
        firstName: 'Rumbidzai',
        lastName: 'Moyo',
        email: 'conductor.rumbi@famba.co.zw',
        phone: '+263 78 210 3341',
        status: 'ACTIVE',
      },
    },
  ];

  const scheduleRules: BusScheduleRuleRecord[] = [
    {
      id: 'rule-hre-byo-0600',
      name: 'Morning Express 06:00 (Daily)',
      routeId: 'route-hre-byo',
      busId: 'bus-1',
      defaultConductorId: 'staff-cond-1',
      departureTimeLocal: '06:00',
      recurrenceType: 'DAILY',
      daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
      effectiveFrom: today,
      horizonDays: 7,
      onlineSeatCapOverride: 45,
      returnMode: 'ONE_WAY',
      returnRouteId: null,
      returnDepartureTimeLocal: null,
      turnaroundMinutes: 90,
      isActive: true,
      exceptions: [],
    },
    {
      id: 'rule-hre-mut-0730',
      name: 'Eastern Highlands 07:30 ↔ 14:00 (Same-Day Return)',
      routeId: 'route-hre-mut',
      busId: 'bus-2',
      defaultConductorId: 'staff-cond-2',
      departureTimeLocal: '07:30',
      recurrenceType: 'DAILY',
      daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
      effectiveFrom: today,
      horizonDays: 7,
      onlineSeatCapOverride: 35,
      returnMode: 'SAME_DAY_RETURN',
      returnRouteId: 'route-hre-mut-rev',
      returnDepartureTimeLocal: '14:00',
      turnaroundMinutes: 60,
      isActive: true,
      exceptions: [],
    },
  ];

  const hreByoRoute: BusRouteRecord = {
    id: 'route-hre-byo',
    code: 'HRE-BYO',
    name: 'Harare → Bulawayo',
    reverseRouteId: 'route-hre-byo-rev',
    isActive: true,
    stops: hreByoStops,
    fares: hreByoFares,
  };
  const hreByoRevRoute = buildReverseRouteRecord(hreByoRoute);

  const hreMutRoute: BusRouteRecord = {
    id: 'route-hre-mut',
    code: 'HRE-MUT',
    name: 'Harare → Mutare',
    reverseRouteId: 'route-hre-mut-rev',
    isActive: true,
    stops: hreMutStops,
    fares: hreMutFares,
  };
  const hreMutRevRoute = buildReverseRouteRecord(hreMutRoute);

  const state: BusDemoState = {
    company: {
      id: 'demo-bus-company-1',
      name: 'ZimExpress Coaches',
      phone: '+263 77 200 8899',
    },
    paymentConfig: {
      mode: 'SANDBOX',
      paynowIntegrationIdMasked: null,
      paynowKeyConfigured: false,
      paynowKeyLast4: null,
      currency: 'USD',
      platformFeeFlatUsd: 0,
      platformFeePct: 0,
      feePayer: 'PASSENGER',
      seatHoldMinutes: 10,
      rescheduleCutoffMinutes: 120,
      webhookUrl: 'https://api.famba.co.zw/api/bus/payments/paynow-webhook/demo-bus-company-1',
    },
    buses,
    routes: [hreByoRoute, hreByoRevRoute, hreMutRoute, hreMutRevRoute],
    conductors,
    scheduleRules,
    trips: [],
    tickets: [],
    scanLogs: [],
  };

  for (const rule of state.scheduleRules) {
    state.trips.push(...materializePreviewRule(state, rule));
  }

  // Seed 2 realistic PAID tickets on today's Harare -> Bulawayo trip so conductor scanner & alighting alerts are immediately testable
  const firstTrip = state.trips.find((t) => t.routeId === 'route-hre-byo' && t.serviceDate === today);
  if (firstTrip) {
    const t1Id = 'tkt-demo-101';
    const t1Code = 'FMB-7K29AP';
    const t1Token = buildDemoSignedToken({ t: t1Id, tr: firstTrip.id, c: t1Code, o: 0, d: 1 });

    const t2Id = 'tkt-demo-102';
    const t2Code = 'FMB-9M44QR';
    const t2Token = buildDemoSignedToken({ t: t2Id, tr: firstTrip.id, c: t2Code, o: 0, d: 4 });

    state.tickets.push(
      {
        id: t1Id,
        orderId: 'ord-demo-1',
        orderRef: 'ORD-DEMO-101',
        tripId: firstTrip.id,
        tripCode: firstTrip.tripCode,
        routeName: 'Harare → Bulawayo',
        companyName: state.company.name,
        busName: buses[0].name,
        fleetNumber: buses[0].fleetNumber,
        departureTime: firstTrip.departureTime,
        serviceDate: firstTrip.serviceDate,
        buyerUserId: 'demo-customer-1',
        ticketCode: t1Code,
        qrToken: t1Token,
        qrCodeDataUrl: buildDeterministicQrSvg(t1Token, t1Code),
        passengerName: 'John Doe',
        passengerPhone: '+263 77 312 4400',
        passengerIdLast4: 'K42',
        originStopId: 'st-hb-0',
        destinationStopId: 'st-hb-1',
        originStopOrder: 0,
        destinationStopOrder: 1,
        originStopName: 'Harare (Roadport Terminal)',
        destinationStopName: 'Kadoma (Kadoma Total Garage)',
        fareAmount: 5,
        currency: 'USD',
        paymentMethod: 'ECOCASH',
        status: 'PAID',
        holdExpiresAt: new Date(Date.now() + 600_000).toISOString(),
        paidAt: new Date(Date.now() - 1800_000).toISOString(),
        createdAt: new Date(Date.now() - 1800_000).toISOString(),
      },
      {
        id: t2Id,
        orderId: 'ord-demo-2',
        orderRef: 'ORD-DEMO-102',
        tripId: firstTrip.id,
        tripCode: firstTrip.tripCode,
        routeName: 'Harare → Bulawayo',
        companyName: state.company.name,
        busName: buses[0].name,
        fleetNumber: buses[0].fleetNumber,
        departureTime: firstTrip.departureTime,
        serviceDate: firstTrip.serviceDate,
        buyerUserId: 'demo-customer-1',
        ticketCode: t2Code,
        qrToken: t2Token,
        qrCodeDataUrl: buildDeterministicQrSvg(t2Token, t2Code),
        passengerName: 'Tariro Chigumba',
        passengerPhone: '+263 78 881 2201',
        passengerIdLast4: 'M19',
        originStopId: 'st-hb-0',
        destinationStopId: 'st-hb-4',
        originStopOrder: 0,
        destinationStopOrder: 4,
        originStopName: 'Harare (Roadport Terminal)',
        destinationStopName: 'Bulawayo (Renkini / City Hall Drop)',
        fareAmount: 15,
        currency: 'USD',
        paymentMethod: 'INNBUCKS',
        status: 'PAID',
        holdExpiresAt: new Date(Date.now() + 600_000).toISOString(),
        paidAt: new Date(Date.now() - 1200_000).toISOString(),
        createdAt: new Date(Date.now() - 1200_000).toISOString(),
      }
    );
  }

  return state;
}

export function loadBusDemoState(): BusDemoState {
  if (typeof window === 'undefined') return buildInitialDemoState();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      const fresh = buildInitialDemoState();
      localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh));
      return fresh;
    }
    const parsed = JSON.parse(raw) as BusDemoState;
    if (!parsed?.routes?.length || !parsed?.trips?.length) {
      const fresh = buildInitialDemoState();
      localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh));
      return fresh;
    }
    if (!parsed.paymentConfig) {
      parsed.paymentConfig = buildInitialDemoState().paymentConfig;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
    }
    return parsed;
  } catch {
    return buildInitialDemoState();
  }
}

export function saveBusDemoState(state: BusDemoState): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

export function resetBusDemoState(): BusDemoState {
  const fresh = buildInitialDemoState();
  saveBusDemoState(fresh);
  return fresh;
}
