export interface SegmentTicketOccupancy {
  originStopOrder: number;
  destinationStopOrder: number;
  status: string;
  holdExpiresAt?: Date | string | null;
}

export interface SegmentAvailabilityResult {
  onlineSeatCap: number;
  maxOccupied: number;
  availableSeats: number;
  perLegOccupancy: Record<number, number>;
}

/**
 * Computes segment-aware seat availability (DEC-11 / Option A).
 *
 * A passenger traveling from stopOrder 0 -> 1 occupies leg 0 (0->1) only,
 * freeing that capacity from stopOrder 1 onward for a rider traveling 1 -> 4.
 */
export function computeSegmentAvailableSeats(
  onlineSeatCap: number,
  tickets: SegmentTicketOccupancy[],
  originStopOrder: number,
  destinationStopOrder: number,
  now: Date = new Date()
): SegmentAvailabilityResult {
  if (destinationStopOrder <= originStopOrder) {
    return {
      onlineSeatCap,
      maxOccupied: onlineSeatCap,
      availableSeats: 0,
      perLegOccupancy: {},
    };
  }

  const perLegOccupancy: Record<number, number> = {};
  for (let leg = originStopOrder; leg < destinationStopOrder; leg++) {
    perLegOccupancy[leg] = 0;
  }

  for (const t of tickets) {
    const isCountedStatus =
      t.status === 'PAID' ||
      t.status === 'BOARDED' ||
      (t.status === 'HELD' &&
        (!t.holdExpiresAt || new Date(t.holdExpiresAt).getTime() > now.getTime()));

    if (!isCountedStatus) continue;

    // Strict segment overlap: ticket covers [t.originStopOrder, t.destinationStopOrder)
    if (t.originStopOrder < destinationStopOrder && t.destinationStopOrder > originStopOrder) {
      const startLeg = Math.max(originStopOrder, t.originStopOrder);
      const endLeg = Math.min(destinationStopOrder, t.destinationStopOrder);
      for (let leg = startLeg; leg < endLeg; leg++) {
        perLegOccupancy[leg] = (perLegOccupancy[leg] || 0) + 1;
      }
    }
  }

  let maxOccupied = 0;
  for (let leg = originStopOrder; leg < destinationStopOrder; leg++) {
    if ((perLegOccupancy[leg] || 0) > maxOccupied) {
      maxOccupied = perLegOccupancy[leg] || 0;
    }
  }

  return {
    onlineSeatCap,
    maxOccupied,
    availableSeats: Math.max(0, onlineSeatCap - maxOccupied),
    perLegOccupancy,
  };
}

export interface StopManifestItem {
  stopOrder: number;
  cityName: string;
  boardingPoint: string;
  offsetMinutes: number;
  boardingCount: number;
  boardedCount: number;
  alightingCount: number;
  alightingPassengers: Array<{
    ticketCode: string;
    passengerName: string;
    status: string;
  }>;
}

/**
 * Builds per-stop boarding and alighting summaries so conductors can
 * see exactly who should get off at intermediate stops (prevents stop overstaying).
 */
export function buildStopManifestSummaries(
  stops: Array<{
    stopOrder: number;
    cityName: string;
    boardingPoint: string;
    offsetMinutes: number;
  }>,
  tickets: Array<{
    ticketCode: string;
    passengerName: string;
    originStopOrder: number;
    destinationStopOrder: number;
    status: string;
  }>
): StopManifestItem[] {
  const active = tickets.filter((t) => t.status === 'PAID' || t.status === 'BOARDED');
  return [...stops]
    .sort((a, b) => a.stopOrder - b.stopOrder)
    .map((stop) => {
      const boardingHere = active.filter((t) => t.originStopOrder === stop.stopOrder);
      const alightingHere = active.filter((t) => t.destinationStopOrder === stop.stopOrder);
      return {
        stopOrder: stop.stopOrder,
        cityName: stop.cityName,
        boardingPoint: stop.boardingPoint,
        offsetMinutes: stop.offsetMinutes,
        boardingCount: boardingHere.length,
        boardedCount: boardingHere.filter((t) => t.status === 'BOARDED').length,
        alightingCount: alightingHere.length,
        alightingPassengers: alightingHere.map((t) => ({
          ticketCode: t.ticketCode,
          passengerName: t.passengerName,
          status: t.status,
        })),
      };
    });
}
