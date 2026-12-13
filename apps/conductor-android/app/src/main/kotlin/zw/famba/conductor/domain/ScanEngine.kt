package zw.famba.conductor.domain

import zw.famba.conductor.crypto.Ed25519TicketVerifier
import zw.famba.conductor.data.ApiHttpException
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
import java.util.UUID

/**
 * Core boarding verification engine shared across live online scans and zero-signal offline boarding.
 *
 * Guarantees:
 * 1. Online scans attach a UUID `clientScanId` for idempotency.
 * 2. Network timeouts / zero-signal gracefully fall back to local SQLite manifest + Ed25519 offline verification.
 * 3. Last-minute tickets bought AFTER manifest download are still cryptographically verified offline using the
 *    trip's cached Ed25519 public key, locked to the active `tripId`, and deduplicated locally.
 * 4. Cancelled departures and suspended/unassigned conductor errors (HTTP 400/401/403) are never bypassed offline.
 */
class ScanEngine(
  private val api: FambaConductorApi,
  private val store: ConductorLocalStore,
  private val nowProvider: () -> String = { Instant.now().toString() },
  private val idProvider: () -> String = { UUID.randomUUID().toString() },
) {

  suspend fun scanTicket(
    baseUrl: String,
    token: String,
    tripId: String,
    rawInput: String,
    stopName: String?,
    deviceId: String,
    forceOffline: Boolean = false,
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
    if (manifest != null && manifest.trip.status == "CANCELLED") {
      return ScanVerdictDto(
        valid = false,
        result = "CANCELLED",
        message = "This departure has been cancelled. Do not board passengers.",
      )
    }

    val isSignedToken = trimmed.startsWith("FMB2.") || trimmed.startsWith("FMB1.")
    val clientScanId = idProvider()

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
        // Explicit auth/revocation/cancelled-trip errors from the server must surface immediately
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
    )
  }

  fun verifyOffline(
    tripId: String,
    trimmedInput: String,
    isSignedToken: Boolean,
    stopName: String?,
    deviceId: String,
    clientScanId: String = idProvider(),
  ): ScanVerdictDto {
    val manifest = store.getManifest(tripId)
      ?: return ScanVerdictDto(
        valid = false,
        result = "NOT_FOUND",
        message = "Trip manifest is not downloaded yet. Connect briefly to download before offline boarding.",
        wasOfflineVerified = true,
      )

    if (manifest.trip.status == "CANCELLED") {
      return ScanVerdictDto(
        valid = false,
        result = "CANCELLED",
        message = "This departure has been cancelled. Do not board passengers.",
        wasOfflineVerified = true,
      )
    }

    val nowIso = nowProvider()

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
          localVerdict = "VALID_BOARDED",
        ),
      )

      return ScanVerdictDto(
        valid = true,
        result = "VALID_BOARDED",
        message = "Valid ticket — ${localTicket.passengerName} boarded (offline).",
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
        return ScanVerdictDto(
          valid = false,
          result = "WRONG_TRIP",
          message = "Wrong bus or departure! Ticket ${payload.c} belongs to a different trip.",
          wasOfflineVerified = true,
          ticket = ScanTicketSnapshotDto(
            id = payload.t,
            ticketCode = payload.c,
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

      val originStop = manifest.trip.stops.firstOrNull { it.stopOrder == payload.o }?.stopName ?: "Stop #${payload.o}"
      val destStop = manifest.trip.stops.firstOrNull { it.stopOrder == payload.d }?.stopName ?: "Stop #${payload.d}"

      store.insertOrIgnorePendingScan(
        PendingScanRecord(
          clientScanId = clientScanId,
          tripId = tripId,
          qrToken = trimmedInput,
          ticketCode = payload.c,
          scannedAtIso = nowIso,
          stopName = stopName,
          deviceId = deviceId,
          localVerdict = "VALID_BOARDED",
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
        OfflineScanPayloadItem(
          clientScanId = rec.clientScanId,
          qrToken = rec.qrToken,
          ticketCode = rec.ticketCode,
          scannedAt = rec.scannedAtIso,
          stopName = rec.stopName,
          deviceId = rec.deviceId,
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
