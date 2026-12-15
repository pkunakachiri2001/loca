package zw.famba.conductor.data

/**
 * Abstraction for offline SQLite storage so production uses Android SQLite WAL
 * and JVM unit tests can exercise the full offline scan/sync engine deterministically.
 */
interface ConductorLocalStore {
  fun saveTripSummaries(trips: List<ConductorTripSummaryDto>)
  fun getTripSummaries(): List<ConductorTripSummaryDto>

  fun saveManifest(manifest: TripManifestResponseDto)
  fun getManifest(tripId: String): CachedTripManifest?
  fun getCachedManifestTripIds(): Set<String>
  fun updateManifestTripStatus(tripId: String, status: String)

  fun findTicketByQrOrCode(tripId: String, rawInput: String): ManifestTicketDto?
  fun markTicketBoardedLocally(
    tripId: String,
    ticketId: String,
    boardedAtIso: String,
    boardedStopName: String?,
  )

  fun insertOrIgnorePendingScan(record: PendingScanRecord): Boolean
  fun hasPendingScanForTokenOrCode(tripId: String, qrToken: String?, ticketCode: String?): Boolean
  fun getUnsyncedScans(tripId: String): List<PendingScanRecord>
  fun getUnsyncedScanCount(tripId: String): Int
  fun getTotalUnsyncedScanCount(): Int
  fun getTripIdsWithPendingScans(): List<String>
  fun markPendingScansSynced(results: List<SyncScanResultItem>)
  fun clearAll()
}
