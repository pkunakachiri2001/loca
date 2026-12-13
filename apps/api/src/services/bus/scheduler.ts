/**
 * Famba Bus Ticketing — Recurring-Rule Schedule Engine (DEC-12, DEC-21)
 *
 * Expands BusScheduleRule definitions (DAILY, WEEKLY, SPECIFIC_DAYS) +
 * BusScheduleException overrides (SKIP, OVERRIDE_BUS, OVERRIDE_TIME,
 * OVERRIDE_CAP, OVERRIDE_CONDUCTOR) into idempotent concrete BusTrip rows,
 * including fixed SAME_DAY_RETURN and NEXT_DAY_RETURN paired turnarounds.
 */

export interface ScheduleRuleInput {
  id: string;
  companyId: string;
  routeId: string;
  busId: string;
  defaultConductorId?: string | null;
  name: string;
  timezone: string;
  departureTimeLocal: string; // "HH:mm"
  recurrenceType: 'DAILY' | 'WEEKLY' | 'SPECIFIC_DAYS' | string;
  daysOfWeek: number[]; // ISO weekdays 1=Mon .. 7=Sun
  specificDates?: Array<Date | string>;
  effectiveFrom: Date | string;
  effectiveUntil?: Date | string | null;
  horizonDays: number;
  onlineSeatCapOverride?: number | null;
  returnMode?: 'ONE_WAY' | 'SAME_DAY_RETURN' | 'NEXT_DAY_RETURN' | string;
  returnRouteId?: string | null;
  returnDepartureTimeLocal?: string | null;
  turnaroundMinutes?: number | null;
  isActive: boolean;
}

export interface ScheduleExceptionInput {
  exceptionDate: Date | string;
  type: 'SKIP' | 'OVERRIDE_BUS' | 'OVERRIDE_TIME' | 'OVERRIDE_CAP' | 'OVERRIDE_CONDUCTOR' | string;
  overrideBusId?: string | null;
  overrideDepartureTimeLocal?: string | null;
  overrideOnlineSeatCap?: number | null;
  overrideConductorId?: string | null;
  reason?: string | null;
}

export function formatIsoDate(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseIsoDateUtc(isoDate: string): Date {
  const clean = isoDate.slice(0, 10);
  return new Date(`${clean}T00:00:00.000Z`);
}

export function addDaysIso(isoDate: string, days: number): string {
  const d = parseIsoDateUtc(isoDate);
  d.setUTCDate(d.getUTCDate() + days);
  return formatIsoDate(d);
}

export function hhmmToMinutes(hhmm: string): number {
  const [hStr = '06', mStr = '00'] = (hhmm || '06:00').split(':');
  const hh = Math.min(23, Math.max(0, parseInt(hStr, 10) || 0));
  const mm = Math.min(59, Math.max(0, parseInt(mStr, 10) || 0));
  return hh * 60 + mm;
}

export function minutesToHhmm(totalMinutes: number): string {
  const clamped = ((totalMinutes % 1440) + 1440) % 1440;
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Validates that a same-day return leg leaves enough time for the outbound journey
 * plus the minimum turnaround buffer (cleaning, fueling, loading).
 */
export function validateSameDayTurnaround(
  outboundHhmm: string,
  routeDurationMinutes: number,
  returnHhmm: string,
  minBufferMinutes = 60
): { ok: boolean; earliestReturnHhmm: string; actualBufferMinutes: number; reason?: string } {
  const outMin = hhmmToMinutes(outboundHhmm);
  const retMin = hhmmToMinutes(returnHhmm);
  const safeDuration = Math.max(30, Number(routeDurationMinutes) || 180);
  const safeBuffer = Math.max(15, Number(minBufferMinutes) || 60);
  const earliestMin = outMin + safeDuration + safeBuffer;
  const actualBufferMinutes = retMin - (outMin + safeDuration);

  if (earliestMin >= 1440) {
    return {
      ok: false,
      earliestReturnHhmm: '23:30',
      actualBufferMinutes,
      reason: `Outbound (${outboundHhmm}) + route duration (${Math.round(safeDuration / 60 * 10) / 10}h) + ${safeBuffer}m turnaround extends past midnight. Use Next-Day Return instead.`,
    };
  }

  const earliestReturnHhmm = minutesToHhmm(earliestMin);
  if (retMin < earliestMin) {
    return {
      ok: false,
      earliestReturnHhmm,
      actualBufferMinutes,
      reason: `Same-day return at ${returnHhmm} is too early (arrives ~${minutesToHhmm(outMin + safeDuration)}). Earliest valid return with ${safeBuffer}m turnaround is ${earliestReturnHhmm}.`,
    };
  }

  return { ok: true, earliestReturnHhmm, actualBufferMinutes };
}

/**
 * ISO weekday: 1 = Monday ... 7 = Sunday
 */
export function getIsoWeekday(isoDate: string): number {
  const d = parseIsoDateUtc(isoDate);
  const jsDay = d.getUTCDay(); // 0=Sun .. 6=Sat
  return jsDay === 0 ? 7 : jsDay;
}

/**
 * Combines YYYY-MM-DD and HH:mm in Africa/Harare (UTC+02:00, no DST).
 */
export function buildHarareDepartureDate(isoDate: string, hhmm: string): Date {
  const [hStr = '06', mStr = '00'] = (hhmm || '06:00').split(':');
  const hh = String(Math.min(23, Math.max(0, parseInt(hStr, 10) || 0))).padStart(2, '0');
  const mm = String(Math.min(59, Math.max(0, parseInt(mStr, 10) || 0))).padStart(2, '0');
  return new Date(`${isoDate.slice(0, 10)}T${hh}:${mm}:00+02:00`);
}

export function expandRuleServiceDates(
  rule: ScheduleRuleInput,
  fromDate: Date = new Date(),
  overrideToDate?: Date
): string[] {
  if (!rule.isActive) return [];

  const todayIso = formatIsoDate(fromDate);
  const effFromIso = formatIsoDate(rule.effectiveFrom);
  const startIso = effFromIso > todayIso ? effFromIso : todayIso;

  const horizon = Math.min(90, Math.max(1, Number(rule.horizonDays) || 14));
  const defaultEnd = parseIsoDateUtc(todayIso);
  defaultEnd.setUTCDate(defaultEnd.getUTCDate() + horizon);
  let endIso = overrideToDate ? formatIsoDate(overrideToDate) : formatIsoDate(defaultEnd);

  if (rule.effectiveUntil) {
    const effUntilIso = formatIsoDate(rule.effectiveUntil);
    if (effUntilIso < endIso) endIso = effUntilIso;
  }

  if (startIso > endIso) return [];

  if (rule.recurrenceType === 'SPECIFIC_DAYS') {
    const specificSet = new Set(
      (rule.specificDates || []).map((d) => formatIsoDate(d))
    );
    return Array.from(specificSet)
      .filter((iso) => iso >= startIso && iso <= endIso)
      .sort();
  }

  const results: string[] = [];
  const cursor = parseIsoDateUtc(startIso);
  const end = parseIsoDateUtc(endIso);

  while (cursor <= end) {
    const iso = formatIsoDate(cursor);
    if (rule.recurrenceType === 'DAILY') {
      results.push(iso);
    } else if (rule.recurrenceType === 'WEEKLY') {
      const weekday = getIsoWeekday(iso);
      if (Array.isArray(rule.daysOfWeek) && rule.daysOfWeek.includes(weekday)) {
        results.push(iso);
      }
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return results;
}

export function buildTripCode(routeCode: string, isoDate: string, hhmm: string): string {
  const dateCompact = isoDate.replace(/-/g, '').slice(2); // YYMMDD
  const timeCompact = (hhmm || '06:00').replace(':', '');
  const cleanRoute = (routeCode || 'BUS').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8);
  return `FMB-${dateCompact}-${timeCompact}-${cleanRoute}`;
}

async function upsertSingleLegTrip(
  prisma: any,
  params: {
    rule: any;
    route: any;
    isoDate: string;
    legDirection: 'OUTBOUND' | 'RETURN';
    effectiveBusId: string;
    effectiveTimeLocal: string;
    effectiveConductorId: string | null;
    totalCapacity: number;
    onlineSeatCap: number;
    isSkip: boolean;
  }
): Promise<{ tripId: string | null; action: 'created' | 'updated' | 'skipped' }> {
  const {
    rule,
    route,
    isoDate,
    legDirection,
    effectiveBusId,
    effectiveTimeLocal,
    effectiveConductorId,
    totalCapacity,
    onlineSeatCap,
    isSkip,
  } = params;

  const serviceDate = parseIsoDateUtc(isoDate);
  const existing = await prisma.busTrip.findFirst({
    where: {
      scheduleRuleId: rule.id,
      serviceDate,
      ...(legDirection === 'RETURN' ? { legDirection: 'RETURN' } : { routeId: route.id }),
    },
    include: {
      tickets: {
        where: { status: { in: ['PAID', 'BOARDED'] } },
        select: { id: true },
      },
    },
  });

  const hasCommittedTickets = (existing?.tickets?.length || 0) > 0;

  if (isSkip) {
    if (existing && !hasCommittedTickets && existing.status === 'SCHEDULED') {
      await prisma.busTrip.update({
        where: { id: existing.id },
        data: { status: 'CANCELLED' },
      });
    }
    return { tripId: existing?.id || null, action: 'skipped' };
  }

  const maxOffsetMinutes =
    (route?.stops || []).reduce(
      (max: number, s: any) => Math.max(max, Number(s.offsetMinutes) || 0),
      0
    ) || 180;

  const departureTime = buildHarareDepartureDate(isoDate, effectiveTimeLocal);
  const estimatedArrivalTime = new Date(departureTime.getTime() + maxOffsetMinutes * 60_000);

  if (!existing) {
    const baseCode = buildTripCode(route?.code || 'BUS', isoDate, effectiveTimeLocal);
    const legSuffix = legDirection === 'RETURN' ? 'R' : '';
    const uniqueCode = `${baseCode}-${rule.id.slice(-3).toUpperCase()}${legSuffix}`;

    const trip = await prisma.busTrip.create({
      data: {
        companyId: rule.companyId,
        routeId: route.id,
        busId: effectiveBusId,
        scheduleRuleId: rule.id,
        serviceDate,
        legDirection,
        tripCode: uniqueCode,
        departureTime,
        estimatedArrivalTime,
        totalCapacity,
        onlineSeatCap,
        status: 'SCHEDULED',
      },
    });

    if (effectiveConductorId) {
      await prisma.busTripConductor.create({
        data: {
          tripId: trip.id,
          staffId: effectiveConductorId,
        },
      }).catch(() => {});
    }

    return { tripId: trip.id, action: 'created' };
  }

  if (!hasCommittedTickets && existing.status === 'SCHEDULED') {
    await prisma.busTrip.update({
      where: { id: existing.id },
      data: {
        busId: effectiveBusId,
        departureTime,
        estimatedArrivalTime,
        totalCapacity,
        onlineSeatCap,
      },
    });
    return { tripId: existing.id, action: 'updated' };
  }

  return { tripId: existing.id, action: 'skipped' };
}

/**
 * Materializes upcoming BusTrip rows for a given BusScheduleRule idempotently.
 * Supports paired SAME_DAY_RETURN and NEXT_DAY_RETURN legs linked via pairedTripId.
 * Protects already-booked trips (PAID / BOARDED) from destructive mutations.
 */
export async function materializeScheduleRuleTrips(
  prisma: any,
  scheduleRuleId: string,
  now: Date = new Date()
): Promise<{ created: number; updated: number; skipped: number }> {
  const rule = await prisma.busScheduleRule.findUnique({
    where: { id: scheduleRuleId },
    include: {
      route: { include: { stops: { orderBy: { stopOrder: 'asc' } } } },
      bus: true,
      exceptions: true,
    },
  });

  if (!rule || !rule.isActive || rule.route?.isActive === false) {
    return { created: 0, updated: 0, skipped: 0 };
  }

  let returnRoute: any = null;
  const hasPairedReturn =
    (rule.returnMode === 'SAME_DAY_RETURN' || rule.returnMode === 'NEXT_DAY_RETURN') &&
    Boolean(rule.returnRouteId) &&
    Boolean(rule.returnDepartureTimeLocal);

  if (hasPairedReturn) {
    returnRoute = await prisma.busRoute.findUnique({
      where: { id: rule.returnRouteId },
      include: { stops: { orderBy: { stopOrder: 'asc' } } },
    });
  }

  const dates = expandRuleServiceDates(rule, now);
  const exceptionMap = new Map<string, ScheduleExceptionInput>();
  for (const ex of rule.exceptions || []) {
    exceptionMap.set(formatIsoDate(ex.exceptionDate), ex);
  }

  let created = 0;
  let updated = 0;
  let skipped = 0;

  for (const isoDate of dates) {
    const ex = exceptionMap.get(isoDate);
    const isSkip = ex?.type === 'SKIP';

    const effectiveBusId =
      ex?.type === 'OVERRIDE_BUS' && ex.overrideBusId ? ex.overrideBusId : rule.busId;
    const effectiveTimeLocal =
      ex?.type === 'OVERRIDE_TIME' && ex.overrideDepartureTimeLocal
        ? ex.overrideDepartureTimeLocal
        : rule.departureTimeLocal;
    const effectiveConductorId =
      ex?.type === 'OVERRIDE_CONDUCTOR' && ex.overrideConductorId
        ? ex.overrideConductorId
        : rule.defaultConductorId || null;

    let effectiveBus = rule.bus;
    if (effectiveBusId !== rule.busId) {
      const overrideBus = await prisma.bus.findUnique({ where: { id: effectiveBusId } });
      if (overrideBus) effectiveBus = overrideBus;
    }

    const totalCapacity = effectiveBus?.totalCapacity || 65;
    const rawCap =
      ex?.type === 'OVERRIDE_CAP' && typeof ex.overrideOnlineSeatCap === 'number'
        ? ex.overrideOnlineSeatCap
        : typeof rule.onlineSeatCapOverride === 'number'
        ? rule.onlineSeatCapOverride
        : effectiveBus?.defaultOnlineSeatCap || totalCapacity;
    const onlineSeatCap = Math.min(totalCapacity, Math.max(1, rawCap));

    const outboundRes = await upsertSingleLegTrip(prisma, {
      rule,
      route: rule.route,
      isoDate,
      legDirection: 'OUTBOUND',
      effectiveBusId,
      effectiveTimeLocal,
      effectiveConductorId,
      totalCapacity,
      onlineSeatCap,
      isSkip,
    });

    if (outboundRes.action === 'created') created++;
    else if (outboundRes.action === 'updated') updated++;
    else skipped++;

    if (hasPairedReturn && returnRoute && returnRoute.isActive !== false) {
      const returnIsoDate =
        rule.returnMode === 'NEXT_DAY_RETURN' ? addDaysIso(isoDate, 1) : isoDate;

      const returnRes = await upsertSingleLegTrip(prisma, {
        rule,
        route: returnRoute,
        isoDate: returnIsoDate,
        legDirection: 'RETURN',
        effectiveBusId,
        effectiveTimeLocal: rule.returnDepartureTimeLocal,
        effectiveConductorId,
        totalCapacity,
        onlineSeatCap,
        isSkip,
      });

      if (returnRes.action === 'created') created++;
      else if (returnRes.action === 'updated') updated++;
      else skipped++;

      if (!isSkip && outboundRes.tripId && returnRes.tripId) {
        await prisma.busTrip.update({
          where: { id: outboundRes.tripId },
          data: { pairedTripId: returnRes.tripId },
        }).catch(() => {});
        await prisma.busTrip.update({
          where: { id: returnRes.tripId },
          data: { pairedTripId: outboundRes.tripId },
        }).catch(() => {});
      }
    }
  }

  return { created, updated, skipped };
}
