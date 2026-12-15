package zw.famba.conductor.domain

import zw.famba.conductor.crypto.Ed25519TicketVerifier
import zw.famba.conductor.data.ApiHttpException
import zw.famba.conductor.data.CachedTripManifest
import zw.famba.conductor.data.ConductorLocalStore
import zw.famba.conductor.data.FambaConductorApi
import zw.famba.conductor.data.OfflineScanPayloadItem
import zw.famba.conductor.data.PendingScanRecord
import zw.famba.conductor.data.ScanTicketRequest
import zw.famba.conductor.data.ScanTicketSnapshotDto
import zw.famba.conductor.data.ScanVerdictDto
import zw.famba.conductor.data.SyncScansResponseDto
import java.io.IOException
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID

/**
 * Core boarding verification engine shared across live online scans and zero-signal offline boarding.
 *
 * Guarantees (DEC-08, DEC-27):
 * 1. Enforces DEC-27 hard time windows both online & offline:
 *    - Boarding opens 2 hours before scheduled departure (`departureTime - 120m`).
 *    - Boarding hard-closes when trip is COMPLETED or 4 hours past estimated arrival (`arrival + 240m`).
 * 2. Detects late-origin boarding (e.g. Harare ticket scanned after bus moved to Kadoma) and returns an
 *    Amber `LATE_ORIGIN_CONFIRM` verdict so the conductor must explicitly Admit or Reject (logged for audit).
 * 3. Online scans attach a UUID `clientScanId` for idempotency; offline scans fall back to local SQLite
 *    manifest + Ed25519 asymmetric verification (even for last-minute tickets bought after manifest sync).
 * 4. Cancelled/completed departures and suspended/unassigned conductor errors (400/401/403) are never bypassed.
 */
class ScanEngine(
  private val api: FambaConductorApi,
  private val store: ConductorLocalStore,
  private val nowProvider: () -> String = { Instant.now().toString() },
  private val idProvider: () -> String = { UUID.randomUUID().toString() },
) {

  companion object {
    const val PRE_BOARDING_OPEN_MINUTES: Long = 120L // 2 hours before departure
    const val LATE_DEPARTURE_PROMPT_MINUTES: Long = 60L // 60 mins past stop departure
    const val POST_ARRIVAL_AUTO_CLOSE_MINUTES: Long = 240L // 4 hours after estimated arrival
    private val HARARE_ZONE: ZoneId = ZoneId.of("Africa/Harare")
    private val TIME_FMT: DateTimeFormatter = DateTimeFormatter.ofPattern("hh:mm a", Locale.US)
  }

  /**
   * Checks DEC-27 hard trip lock conditions (CANCELLED, COMPLETED, >2h early, >4h past arrival).
   * Returns a rejecting ScanVerdictDto if locked, or null if scanning is allowed.
   */
  fun evaluateHardTimeLock(manifest: CachedTripManifest?, nowIso: String = nowProvider()): ScanVerdictDto? {
    val trip = manifest?.trip ?: return null
    if (trip.status == "CANCELLED") {
      return ScanVerdictDto(
        valid = false,
        result = "CANCELLED",
        message = "This departure has been cancelled. Do not board passengers.",
      )
    }
    if (trip.status == "COMPLETED") {
      return ScanVerdictDto(
        valid = false,
        result = "TRIP_CLOSED",
        message = "This trip has already been completed. Boarding is closed.",
      )
    }

    val nowInstant = runCatching { Instant.parse(nowIso) }.getOrNull() ?: return null
    val depInstant = runCatching { Instant.parse(trip.departureTime.trim()) }.getOrNull()
    if (depInstant != null) {
      val openInstant = depInstant.minusSeconds(PRE_BOARDING_OPEN_MINUTES * 60L)
      if (nowInstant.isBefore(openInstant)) {
        val openLabel = openInstant.atZone(HARARE_ZONE).format(TIME_FMT)
        return ScanVerdictDto(
          valid = false,
          result = "TOO_EARLY",
          message = "Boarding has not opened yet. Scanning opens 2 hours before departure (at $openLabel CAT).",
        )
      }

      val arrInstant = trip.estimatedArrivalTime?.takeIf { it.isNotBlank() }?.let {
        runCatching { Instant.parse(it.trim()) }.getOrNull()
      } ?: depInstant.plusSeconds(360L * 60L)

      val closeInstant = arrInstant.plusSeconds(POST_ARRIVAL_AUTO_CLOSE_MINUTES * 60L)
      if (nowInstant.isAfter(closeInstant)) {
        return ScanVerdictDto(
          valid = false,
          result = "TRIP_CLOSED",
          message = "This departure has ended (more than 4 hours past scheduled arrival). Boarding is closed.",
        )
      }
    }
    return null
  }

  private fun resolveCurrentStopOrder(manifest: CachedTripManifest?, stopName: String?): Int? {
    if (manifest == null || stopName.isNullOrBlank()) return null
    val cleanTarget = stopName.trim().substringBefore("(").trim()
    val match = manifest.trip.stops.firstOrNull { stop ->
      val d = stop.displayName.substringBefore("(").trim()
      d.equals(cleanTarget, ignoreCase = true) || stop.displayName.equals(stopName.trim(), ignoreCase = true)
    }
    return match?.stopOrder
  }

  /**
   * Pre-checks whether a valid PAID ticket's origin stop has already passed the bus's current stop
   * (e.g. Harare ticket scanned after bus moved to Kadoma). Returns an Amber confirmation verdict
   * without marking the ticket boarded, unless `allowLateOrigin` is true.
   */
  private fun checkLateOriginGate(
    tripId: String,
    manifest: CachedTripManifest?,
    trimmedInput: String,
    stopName: String?,
    allowLateOrigin: Boolean,
  ): ScanVerdictDto? {
    if (allowLateOrigin || manifest == null) return null
    val currentOrder = resolveCurrentStopOrder(manifest, stopName) ?: return null
    if (currentOrder <= 0) return null

    val currentStopClean = stopName?.trim()?.substringBefore("(")?.trim().orEmpty().ifBlank { "current stop" }

    // 1) Check manifest ticket first
    val localTicket = store.findTicketByQrOrCode(tripId, trimmedInput)
    if (localTicket != null && localTicket.status == "PAID" && localTicket.originStopOrder < currentOrder) {
      val originClean = localTicket.originStopName.substringBefore("(").trim()
      return ScanVerdictDto(
        valid = false,
        result = "LATE_ORIGIN_CONFIRM",
        message = "Ticket origin was $originClean, but bus is currently at $currentStopClean. Admit passenger anyway?",
        requiresLateOriginConfirmation = true,
        pendingRawInput = trimmedInput,
        ticket = ScanTicketSnapshotDto(
          id = localTicket.id,
          ticketCode = localTicket.ticketCode,
          passengerName = localTicket.passengerName,
          passengerPhone = localTicket.passengerPhone,
          originStopName = localTicket.originStopName,
          destinationStopName = localTicket.destinationStopName,
        ),
      )
    }

    // 2) Check last-minute FMB2 Ed25519 QR token if not in manifest
    if (localTicket == null && trimmedInput.startsWith("FMB2.")) {
      val verify = Ed25519TicketVerifier.verifyToken(trimmedInput, manifest.verificationKey)
      val payload = verify.payload
      if (verify.valid && payload != null && payload.tr == tripId && payload.o < currentOrder) {
        val originStop = manifest.trip.stops.firstOrNull { it.stopOrder == payload.o }?.displayName ?: "Stop #${payload.o}"
        val destStop = manifest.trip.stops.firstOrNull { it.stopOrder == payload.d }?.displayName ?: "Stop #${payload.d}"
        val originClean = originStop.substringBefore("(").trim()
        return ScanVerdictDto(
          valid = false,
          result = "LATE_ORIGIN_CONFIRM",
          message = "Ticket origin was $originClean, but bus is currently at $currentStopClean. Admit passenger anyway?",
          requiresLateOriginConfirmation = true,
          pendingRawInput = trimmedInput,
          ticket = ScanTicketSnapshotDto(
            id = payload.t,
            ticketCode = payload.c,
            passengerName = "Recent Online Booking",
            originStopName = originStop,
            destinationStopName = destStop,
          ),
        )
      }
    }

    return null
  }

  suspend fun scanTicket(
    baseUrl: String,
    token: String,
    tripId: String,
    rawInput: String,
    stopName: String?,
    deviceId: String,
    forceOffline: Boolean = false,
    allowLateOrigin: Boolean = false,
    auditNote: String? = null,
  ): ScanVerdictDto {
    val trimmed = rawInput.trim()
    if (trimmed.isEmpty()) {
      return ScanVerdictDto(
        valid = false,
        result = "NOT_FOUND",
        message = "Enter a ticket code or scan a QR pass.",
      )
    }

    val manifest = store.getManifest(tripId)
    val timeLock = evaluateHardTimeLock(manifest)
    if (timeLock != null) {
      return timeLock
    }

    // Amber Late-Origin Confirmation Gate (DEC-27) before committing online or offline boarding
    val lateGate = checkLateOriginGate(tripId, manifest, trimmed, stopName, allowLateOrigin)
    if (lateGate != null) {
      return lateGate
    }

    val isSignedToken = trimmed.startsWith("FMB2.") || trimmed.startsWith("FMB1.")
    val clientScanId = idProvider()
    val effectiveAuditNote = listOfNotNull(
      if (allowLateOrigin) "LATE_ORIGIN_ADMITTED" else null,
      auditNote?.takeIf { it.isNotBlank() },
    ).joinToString(" | ").ifBlank { null }

    if (!forceOffline) {
      try {
        val onlineVerdict = api.scanTicketOnline(
          baseUrl = baseUrl,
          token = token,
          tripId = tripId,
          request = ScanTicketRequest(
            qrToken = if (isSignedToken) trimmed else null,
            ticketCode = if (isSignedToken) null else trimmed.uppercase(),
            stopName = stopName,
            deviceId = deviceId,
            clientScanId = clientScanId,
            lateOriginOverride = allowLateOrigin,
            auditNote = effectiveAuditNote,
          ),
        )
        // Mirror accepted boarding into local cache immediately so offline fallback stays accurate
        if (onlineVerdict.valid && onlineVerdict.ticket != null && onlineVerdict.ticket.id.isNotBlank()) {
          store.markTicketBoardedLocally(
            tripId = tripId,
            ticketId = onlineVerdict.ticket.id,
            boardedAtIso = onlineVerdict.ticket.boardedAt ?: nowProvider(),
            boardedStopName = onlineVerdict.ticket.boardedStopName ?: stopName,
          )
        }
        return onlineVerdict
      } catch (httpErr: ApiHttpException) {
        // Explicit auth/revocation/cancelled/time-lock errors from the server must surface immediately
        if (httpErr.statusCode == 400 || httpErr.statusCode == 401 || httpErr.statusCode == 403) {
          throw httpErr
        }
        // Transient 5xx falls through to offline verification
      } catch (_: IOException) {
        // Offline / highway signal drop -> fall through to offline verification
      }
    }

    return verifyOffline(
      tripId = tripId,
      trimmedInput = trimmed,
      isSignedToken = isSignedToken,
      stopName = stopName,
      deviceId = deviceId,
      clientScanId = clientScanId,
      allowLateOrigin = allowLateOrigin,
    )
  }

  fun verifyOffline(
    tripId: String,
    trimmedInput: String,
    isSignedToken: Boolean,
    stopName: String?,
    deviceId: String,
    clientScanId: String = idProvider(),
    allowLateOrigin: Boolean = false,
  ): ScanVerdictDto {
    val manifest = store.getManifest(tripId)
      ?: return ScanVerdictDto(
        valid = false,
        result = "NOT_FOUND",
        message = "Trip manifest is not downloaded yet. Connect briefly to download before offline boarding.",
        wasOfflineVerified = true,
      )

    val nowIso = nowProvider()
    val timeLock = evaluateHardTimeLock(manifest, nowIso)
    if (timeLock != null) {
      return timeLock.copy(wasOfflineVerified = true)
    }

    val lateGate = checkLateOriginGate(tripId, manifest, trimmedInput, stopName, allowLateOrigin)
    if (lateGate != null) {
      return lateGate.copy(wasOfflineVerified = true)
    }

    // 1. Check local SQLite manifest first (instant <5ms lookup)
    val localTicket = store.findTicketByQrOrCode(tripId, trimmedInput)
    if (localTicket != null) {
      val snapshot = ScanTicketSnapshotDto(
        id = localTicket.id,
        ticketCode = localTicket.ticketCode,
        passengerName = localTicket.passengerName,
        passengerPhone = localTicket.passengerPhone,
        originStopName = localTicket.originStopName,
        destinationStopName = localTicket.destinationStopName,
        boardedAt = localTicket.boardedAt,
        boardedStopName = localTicket.boardedStopName,
      )

      if (localTicket.status == "BOARDED" || localTicket.status == "ALIGHTED") {
        val stopSuffix = localTicket.boardedStopName?.let { " at $it" }.orEmpty()
        return ScanVerdictDto(
          valid = false,
          result = "ALREADY_BOARDED",
          message = "Already scanned$stopSuffix. Do not admit twice.",
          wasOfflineVerified = true,
          ticket = snapshot,
        )
      }

      if (localTicket.status == "CANCELLED" || localTicket.status == "REFUNDED") {
        return ScanVerdictDto(
          valid = false,
          result = "CANCELLED",
          message = "This ticket is no longer active.",
          wasOfflineVerified = true,
          ticket = snapshot,
        )
      }

      if (localTicket.status != "PAID") {
        return ScanVerdictDto(
          valid = false,
          result = "UNPAID_OR_EXPIRED",
          message = "Ticket payment is not confirmed.",
          wasOfflineVerified = true,
          ticket = snapshot,
        )
      }

      // Valid PAID ticket in cached manifest -> mark boarded locally + enqueue idempotent sync
      store.markTicketBoardedLocally(tripId, localTicket.id, nowIso, stopName)
      store.insertOrIgnorePendingScan(
        PendingScanRecord(
          clientScanId = clientScanId,
          tripId = tripId,
          qrToken = if (isSignedToken) trimmedInput else localTicket.qrToken.ifBlank { null },
          ticketCode = localTicket.ticketCode,
          scannedAtIso = nowIso,
          stopName = stopName,
          deviceId = deviceId,
          localVerdict = if (allowLateOrigin) "VALID_BOARDED_LATE_ORIGIN" else "VALID_BOARDED",
        ),
      )

      return ScanVerdictDto(
        valid = true,
        result = "VALID_BOARDED",
        message = if (allowLateOrigin) {
          "Late boarding approved — ${localTicket.passengerName} boarded (offline)."
        } else {
          "Valid ticket — ${localTicket.passengerName} boarded (offline)."
        },
        wasOfflineVerified = true,
        ticket = snapshot.copy(boardedAt = nowIso, boardedStopName = stopName),
      )
    }

    // 2. Ticket not in cached manifest: if it is a signed FMB2 QR token, verify cryptographically offline!
    if (trimmedInput.startsWith("FMB2.")) {
      val verify = Ed25519TicketVerifier.verifyToken(trimmedInput, manifest.verificationKey)
      if (!verify.valid || verify.payload == null) {
        return ScanVerdictDto(
          valid = false,
          result = "INVALID_SIGNATURE",
          message = verify.reason ?: "Invalid or forged ticket QR code.",
          wasOfflineVerified = true,
        )
      }

      val payload = verify.payload
      if (payload.tr != tripId) {
        val otherTrip = store.getTripSummaries().firstOrNull { it.id == payload.tr }
        return ScanVerdictDto(
          valid = false,
          result = "WRONG_TRIP",
          message = "Ticket belongs to another departure.",
          wasOfflineVerified = true,
          ticket = ScanTicketSnapshotDto(
            id = payload.t,
            ticketCode = payload.c,
            expectedRouteName = otherTrip?.route?.name,
            expectedServiceDate = otherTrip?.serviceDate,
            expectedDepartureTime = otherTrip?.departureTime,
            expectedTripCode = otherTrip?.tripCode,
          ),
        )
      }

      // Prevent scanning the same last-minute offline ticket twice before signal returns
      if (store.hasPendingScanForTokenOrCode(tripId, trimmedInput, payload.c)) {
        return ScanVerdictDto(
          valid = false,
          result = "ALREADY_BOARDED",
          message = "Ticket ${payload.c} was already scanned on this device.",
          wasOfflineVerified = true,
          ticket = ScanTicketSnapshotDto(
            id = payload.t,
            ticketCode = payload.c,
          ),
        )
      }

      val originStop = manifest.trip.stops.firstOrNull { it.stopOrder == payload.o }?.displayName ?: "Stop #${payload.o}"
      val destStop = manifest.trip.stops.firstOrNull { it.stopOrder == payload.d }?.displayName ?: "Stop #${payload.d}"

      store.insertOrIgnorePendingScan(
        PendingScanRecord(
          clientScanId = clientScanId,
          tripId = tripId,
          qrToken = trimmedInput,
          ticketCode = payload.c,
          scannedAtIso = nowIso,
          stopName = stopName,
          deviceId = deviceId,
          localVerdict = if (allowLateOrigin) "VALID_BOARDED_LATE_ORIGIN" else "VALID_BOARDED",
        ),
      )

      return ScanVerdictDto(
        valid = true,
        result = "VALID_BOARDED",
        message = "Valid last-minute ticket (${payload.c}) verified offline — will sync when online.",
        wasOfflineVerified = true,
        ticket = ScanTicketSnapshotDto(
          id = payload.t,
          ticketCode = payload.c,
          passengerName = "Recent Online Booking",
          originStopName = originStop,
          destinationStopName = destStop,
          boardedAt = nowIso,
          boardedStopName = stopName,
        ),
      )
    }

    // 3. Unknown manual code or legacy token not present in manifest
    return ScanVerdictDto(
      valid = false,
      result = "NOT_FOUND",
      message = "Ticket not found on this bus manifest. Refresh manifest if booked recently.",
      wasOfflineVerified = true,
    )
  }

  suspend fun syncPendingScans(
    baseUrl: String,
    token: String,
    tripId: String,
  ): SyncScansResponseDto {
    val pending = store.getUnsyncedScans(tripId)
    if (pending.isEmpty()) {
      return SyncScansResponseDto(results = emptyList(), syncedCount = 0, replayedCount = 0, conflictCount = 0)
    }

    val payloadItems = pending
      .sortedBy { it.scannedAtIso }
      .map { rec ->
        val isLateOrigin = rec.localVerdict == "VALID_BOARDED_LATE_ORIGIN"
        OfflineScanPayloadItem(
          clientScanId = rec.clientScanId,
          qrToken = rec.qrToken,
          ticketCode = rec.ticketCode,
          scannedAt = rec.scannedAtIso,
          stopName = rec.stopName,
          deviceId = rec.deviceId,
          lateOriginOverride = isLateOrigin,
          auditNote = if (isLateOrigin) "LATE_ORIGIN_ADMITTED_OFFLINE" else null,
        )
      }

    val response = api.syncOfflineScans(baseUrl, token, tripId, payloadItems)
    store.markPendingScansSynced(response.results)

    // Refresh manifest immediately after sync so boarded counts & last-minute passengers stay current
    runCatching {
      val refreshed = api.fetchTripManifest(baseUrl, token, tripId)
      store.saveManifest(refreshed)
    }

    return response
  }
}
