package zw.famba.conductor.domain

import kotlinx.coroutines.test.runTest
import net.i2p.crypto.eddsa.EdDSAEngine
import net.i2p.crypto.eddsa.EdDSAPrivateKey
import net.i2p.crypto.eddsa.spec.EdDSANamedCurveTable
import net.i2p.crypto.eddsa.spec.EdDSAPrivateKeySpec
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import zw.famba.conductor.data.ApiHttpException
import zw.famba.conductor.data.BusStopDto
import zw.famba.conductor.data.CachedTripManifest
import zw.famba.conductor.data.ConductorLocalStore
import zw.famba.conductor.data.ConductorTripSummaryDto
import zw.famba.conductor.data.FambaConductorApi
import zw.famba.conductor.data.LoginResponseData
import zw.famba.conductor.data.ManifestTicketDto
import zw.famba.conductor.data.ManifestTripDto
import zw.famba.conductor.data.OfflineScanPayloadItem
import zw.famba.conductor.data.PendingScanRecord
import zw.famba.conductor.data.RefreshResponseData
import zw.famba.conductor.data.ScanTicketRequest
import zw.famba.conductor.data.ScanVerdictDto
import zw.famba.conductor.data.SyncScanResultItem
import zw.famba.conductor.data.SyncScansResponseDto
import zw.famba.conductor.data.TripLifecycleRequest
import zw.famba.conductor.data.TripLifecycleResponseDto
import zw.famba.conductor.data.TripManifestResponseDto
import zw.famba.conductor.data.VerificationKeyDto
import java.io.IOException
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.Base64

class ScanEngineTest {

  private class InMemoryConductorStore : ConductorLocalStore {
    private var trips: List<ConductorTripSummaryDto> = emptyList()
    private val manifests = mutableMapOf<String, CachedTripManifest>()
    private val pending = linkedMapOf<String, PendingScanRecord>()

    override fun saveTripSummaries(trips: List<ConductorTripSummaryDto>) {
      this.trips = trips
    }

    override fun getTripSummaries(): List<ConductorTripSummaryDto> = trips

    override fun saveManifest(manifest: TripManifestResponseDto) {
      manifests[manifest.trip.id] = CachedTripManifest(
        trip = manifest.trip,
        verificationKey = manifest.verificationKey,
        syncedAt = manifest.syncedAt,
        manifestVersion = manifest.manifestVersion,
        tickets = manifest.tickets,
        stopSummaries = manifest.stopSummaries,
      )
    }

    override fun getManifest(tripId: String): CachedTripManifest? = manifests[tripId]

    override fun getCachedManifestTripIds(): Set<String> = manifests.keys.toSet()

    override fun updateManifestTripStatus(tripId: String, status: String) {
      val existing = manifests[tripId] ?: return
      manifests[tripId] = existing.copy(trip = existing.trip.copy(status = status))
    }

    override fun findTicketByQrOrCode(tripId: String, rawInput: String): ManifestTicketDto? {
      val trimmed = rawInput.trim()
      val upper = trimmed.uppercase()
      return manifests[tripId]?.tickets?.firstOrNull {
        it.qrToken == trimmed || it.ticketCode.uppercase() == upper
      }
    }

    override fun markTicketBoardedLocally(
      tripId: String,
      ticketId: String,
      boardedAtIso: String,
      boardedStopName: String?,
    ) {
      val m = manifests[tripId] ?: return
      manifests[tripId] = m.copy(
        tickets = m.tickets.map {
          if (it.id == ticketId) it.copy(status = "BOARDED", boardedAt = boardedAtIso, boardedStopName = boardedStopName)
          else it
        },
      )
    }

    override fun insertOrIgnorePendingScan(record: PendingScanRecord): Boolean {
      if (pending.containsKey(record.clientScanId)) return false
      pending[record.clientScanId] = record
      return true
    }

    override fun hasPendingScanForTokenOrCode(tripId: String, qrToken: String?, ticketCode: String?): Boolean {
      return pending.values.any {
        it.tripId == tripId &&
          it.localVerdict == "VALID_BOARDED" &&
          ((!qrToken.isNullOrBlank() && it.qrToken == qrToken) ||
            (!ticketCode.isNullOrBlank() && it.ticketCode?.uppercase() == ticketCode.uppercase()))
      }
    }

    override fun getUnsyncedScans(tripId: String): List<PendingScanRecord> {
      return pending.values.filter { it.tripId == tripId && !it.synced }.sortedBy { it.scannedAtIso }
    }

    override fun getUnsyncedScanCount(tripId: String): Int = getUnsyncedScans(tripId).size

    override fun getTotalUnsyncedScanCount(): Int = pending.values.count { !it.synced }

    override fun getTripIdsWithPendingScans(): List<String> =
      pending.values.filter { !it.synced }.map { it.tripId }.distinct()

    override fun markPendingScansSynced(results: List<SyncScanResultItem>) {
      for (r in results) {
        val id = r.clientScanId ?: continue
        val rec = pending[id] ?: continue
        pending[id] = rec.copy(synced = true, conflict = r.conflict)
      }
    }

    override fun clearAll() {
      trips = emptyList()
      manifests.clear()
      pending.clear()
    }
  }

  private class FakeApi(
    var failNetwork: Boolean = false,
    var httpFailure: ApiHttpException? = null,
    val receivedSyncBatches: MutableList<List<OfflineScanPayloadItem>> = mutableListOf(),
  ) : FambaConductorApi {
    override suspend fun login(baseUrl: String, email: String, password: String): LoginResponseData {
      error("Not used")
    }

    override suspend fun refreshSession(baseUrl: String, refreshToken: String): RefreshResponseData {
      return RefreshResponseData(accessToken = "refreshed-jwt", refreshToken = "refreshed-rt")
    }

    override suspend fun fetchAssignedTrips(baseUrl: String, token: String): List<ConductorTripSummaryDto> = emptyList()

    override suspend fun fetchTripManifest(baseUrl: String, token: String, tripId: String): TripManifestResponseDto {
      throw IOException("Skip refresh in unit test")
    }

    override suspend fun scanTicketOnline(
      baseUrl: String,
      token: String,
      tripId: String,
      request: ScanTicketRequest,
    ): ScanVerdictDto {
      httpFailure?.let { throw it }
      if (failNetwork) throw IOException("No highway signal")
      return ScanVerdictDto(valid = true, result = "VALID_BOARDED", message = "Online OK")
    }

    override suspend fun syncOfflineScans(
      baseUrl: String,
      token: String,
      tripId: String,
      scans: List<OfflineScanPayloadItem>,
    ): SyncScansResponseDto {
      receivedSyncBatches.add(scans)
      return SyncScansResponseDto(
        results = scans.map {
          SyncScanResultItem(clientScanId = it.clientScanId, valid = true, result = "VALID_BOARDED")
        },
        syncedCount = scans.size,
      )
    }

    override suspend fun updateTripLifecycle(
      baseUrl: String,
      token: String,
      tripId: String,
      request: TripLifecycleRequest,
    ): TripLifecycleResponseDto {
      return TripLifecycleResponseDto(tripId = tripId, status = "BOARDING", manifestVersion = 2)
    }
  }

  private val edSpec = EdDSANamedCurveTable.getByName(EdDSANamedCurveTable.ED_25519)

  private fun buildEd25519KeyAndSigner(): Pair<EdDSAPrivateKey, VerificationKeyDto> {
    val seed = MessageDigest.getInstance("SHA-256")
      .digest("famba-ed25519-v2:test-unit-secret".toByteArray(StandardCharsets.UTF_8))
    val privSpec = EdDSAPrivateKeySpec(seed, edSpec)
    val priv = EdDSAPrivateKey(privSpec)
    val pubRaw = privSpec.a.toByteArray()
    return priv to VerificationKeyDto(
      algorithm = "Ed25519",
      tokenVersion = "FMB2",
      publicKeyRawBase64Url = Base64.getUrlEncoder().withoutPadding().encodeToString(pubRaw),
    )
  }

  private fun signToken(priv: EdDSAPrivateKey, payloadJson: String): String {
    val enc = Base64.getUrlEncoder().withoutPadding().encodeToString(payloadJson.toByteArray(StandardCharsets.UTF_8))
    val engine = EdDSAEngine(MessageDigest.getInstance(edSpec.hashAlgorithm))
    engine.initSign(priv)
    engine.update("FMB2.$enc".toByteArray(StandardCharsets.UTF_8))
    val sig = Base64.getUrlEncoder().withoutPadding().encodeToString(engine.sign())
    return "FMB2.$enc.$sig"
  }

  @Test
  fun offlineManifestScanAndLastMinuteEd25519VerificationAndChronologicalSync() = runTest {
    val (priv, keyDto) = buildEd25519KeyAndSigner()
    val store = InMemoryConductorStore()
    val api = FakeApi(failNetwork = true)
    var clockTick = 0
    val timestamps = listOf(
      "2026-12-14T06:01:00Z",
      "2026-12-14T06:02:00Z",
      "2026-12-14T06:03:00Z",
    )
    var idSeq = 0
    val engine = ScanEngine(
      api = api,
      store = store,
      nowProvider = { timestamps[(clockTick++).coerceAtMost(timestamps.lastIndex)] },
      idProvider = { "scan-uuid-${++idSeq}" },
    )

    val existingToken = signToken(priv, """{"t":"tkt_1","tr":"trip_1","c":"FMB-AAA111","o":0,"d":2}""")
    store.saveManifest(
      TripManifestResponseDto(
        syncedAt = "2026-12-14T05:45:00Z",
        manifestVersion = 1,
        verificationKey = keyDto,
        trip = ManifestTripDto(
          id = "trip_1",
          tripCode = "FMB-HREBYO",
          departureTime = "2026-12-14T06:00:00Z",
          estimatedArrivalTime = "2026-12-14T12:00:00Z",
          status = "BOARDING",
          stops = listOf(
            BusStopDto("s0", 0, "Harare"),
            BusStopDto("s1", 1, "Kadoma"),
            BusStopDto("s2", 2, "Bulawayo"),
          ),
        ),
        tickets = listOf(
          ManifestTicketDto(
            id = "tkt_1",
            ticketCode = "FMB-AAA111",
            qrToken = existingToken,
            passengerName = "Chipo Moyo",
            passengerPhone = "+263771000111",
            originStopOrder = 0,
            destinationStopOrder = 2,
            originStopName = "Harare",
            destinationStopName = "Bulawayo",
            status = "PAID",
          ),
        ),
      ),
    )

    // 1. Network outage falls back seamlessly to offline SQLite manifest
    val v1 = engine.scanTicket("http://localhost:5000", "jwt", "trip_1", existingToken, "Harare", "dev-1")
    assertTrue(v1.valid)
    assertTrue(v1.wasOfflineVerified)
    assertEquals("VALID_BOARDED", v1.result)

    // 2. Duplicate screenshot replay of manifest ticket immediately rejected offline
    val v1Dup = engine.scanTicket("http://localhost:5000", "jwt", "trip_1", existingToken, "Harare", "dev-1")
    assertFalse(v1Dup.valid)
    assertEquals("ALREADY_BOARDED", v1Dup.result)

    // 3. Last-minute passenger bought ticket AFTER manifest download -> verified via Ed25519 public key!
    val lastMinuteToken = signToken(priv, """{"t":"tkt_99","tr":"trip_1","c":"FMB-ZZZ999","o":1,"d":2}""")
    val v2 = engine.scanTicket("http://localhost:5000", "jwt", "trip_1", lastMinuteToken, "Kadoma", "dev-1")
    assertTrue(v2.valid)
    assertTrue(v2.wasOfflineVerified)
    assertEquals("FMB-ZZZ999", v2.ticket?.ticketCode)
    assertEquals("Kadoma", v2.ticket?.originStopName)
    assertEquals("Bulawayo", v2.ticket?.destinationStopName)

    // 4. Re-scanning the same last-minute offline ticket is blocked locally before sync
    val v2Dup = engine.scanTicket("http://localhost:5000", "jwt", "trip_1", lastMinuteToken, "Kadoma", "dev-1")
    assertFalse(v2Dup.valid)
    assertEquals("ALREADY_BOARDED", v2Dup.result)

    // 5. Valid Ed25519 ticket belonging to a DIFFERENT trip is rejected as WRONG_TRIP offline
    val wrongTripToken = signToken(priv, """{"t":"tkt_other","tr":"trip_OTHER","c":"FMB-OTH123","o":0,"d":2}""")
    val vWrong = engine.scanTicket("http://localhost:5000", "jwt", "trip_1", wrongTripToken, "Harare", "dev-1")
    assertFalse(vWrong.valid)
    assertEquals("WRONG_TRIP", vWrong.result)

    // 6. Sync pending offline scans when signal returns
    assertEquals(2, store.getUnsyncedScanCount("trip_1"))
    api.failNetwork = false
    val syncResp = engine.syncPendingScans("http://localhost:5000", "jwt", "trip_1")
    assertEquals(2, syncResp.syncedCount)
    assertEquals(0, store.getUnsyncedScanCount("trip_1"))
    assertEquals(listOf("FMB-AAA111", "FMB-ZZZ999"), api.receivedSyncBatches.single().map { it.ticketCode })
  }

  @Test
  fun dec27TimeGuardrailsAndLateOriginAmberGate() = runTest {
    val (priv, keyDto) = buildEd25519KeyAndSigner()
    val store = InMemoryConductorStore()
    val api = FakeApi(failNetwork = true)
    var currentNow = "2026-12-14T03:00:00Z" // 3 hours before 06:00Z departure -> TOO_EARLY!
    var idSeq = 0
    val engine = ScanEngine(
      api = api,
      store = store,
      nowProvider = { currentNow },
      idProvider = { "dec27-uuid-${++idSeq}" },
    )

    val hreToken = signToken(priv, """{"t":"tkt_hre","tr":"trip_dec27","c":"FMB-HRE001","o":0,"d":2}""")
    store.saveManifest(
      TripManifestResponseDto(
        syncedAt = "2026-12-14T02:55:00Z",
        manifestVersion = 1,
        verificationKey = keyDto,
        trip = ManifestTripDto(
          id = "trip_dec27",
          tripCode = "FMB-DEC27",
          departureTime = "2026-12-14T06:00:00Z",
          estimatedArrivalTime = "2026-12-14T12:00:00Z",
          status = "SCHEDULED",
          stops = listOf(
            BusStopDto("s0", 0, "Harare", offsetMinutes = 0),
            BusStopDto("s1", 1, "Kadoma", offsetMinutes = 110),
            BusStopDto("s2", 2, "Bulawayo", offsetMinutes = 360),
          ),
        ),
        tickets = listOf(
          ManifestTicketDto(
            id = "tkt_hre",
            ticketCode = "FMB-HRE001",
            qrToken = hreToken,
            passengerName = "Chipo LateOrigin",
            passengerPhone = "+263771112233",
            originStopOrder = 0,
            destinationStopOrder = 2,
            originStopName = "Harare",
            destinationStopName = "Bulawayo",
            status = "PAID",
          ),
        ),
      ),
    )

    // 1. Scanning 3 hours before departure -> hard-blocked TOO_EARLY
    val early = engine.scanTicket("http://localhost:5000", "jwt", "trip_dec27", hreToken, "Harare", "dev-1")
    assertFalse(early.valid)
    assertEquals("TOO_EARLY", early.result)

    // 2. Move clock to 08:00Z (in transit at Kadoma) -> Harare ticket triggers Amber LATE_ORIGIN_CONFIRM without boarding
    currentNow = "2026-12-14T08:00:00Z"
    val amber = engine.scanTicket("http://localhost:5000", "jwt", "trip_dec27", hreToken, "Kadoma", "dev-1")
    assertFalse(amber.valid)
    assertTrue(amber.requiresLateOriginConfirmation)
    assertEquals("LATE_ORIGIN_CONFIRM", amber.result)
    assertEquals(0, store.getUnsyncedScanCount("trip_dec27")) // NOT boarded yet!

    // 3. Conductor taps Admit Late Passenger (allowLateOrigin = true) -> boards & queues audit
    val admitted = engine.scanTicket(
      baseUrl = "http://localhost:5000",
      token = "jwt",
      tripId = "trip_dec27",
      rawInput = hreToken,
      stopName = "Kadoma",
      deviceId = "dev-1",
      allowLateOrigin = true,
    )
    assertTrue(admitted.valid)
    assertEquals("VALID_BOARDED", admitted.result)
    assertEquals(1, store.getUnsyncedScanCount("trip_dec27"))

    // 4. Move clock to 16:30Z (4.5 hours past 12:00Z arrival) -> hard-closed TRIP_CLOSED
    currentNow = "2026-12-14T16:30:00Z"
    val closed = engine.scanTicket("http://localhost:5000", "jwt", "trip_dec27", hreToken, "Bulawayo", "dev-1")
    assertFalse(closed.valid)
    assertEquals("TRIP_CLOSED", closed.result)

    // 5. Explicitly completed trip -> hard-closed TRIP_CLOSED even during normal window
    currentNow = "2026-12-14T08:30:00Z"
    store.updateManifestTripStatus("trip_dec27", "COMPLETED")
    val completed = engine.scanTicket("http://localhost:5000", "jwt", "trip_dec27", hreToken, "Kadoma", "dev-1")
    assertFalse(completed.valid)
    assertEquals("TRIP_CLOSED", completed.result)
  }

  @Test
  fun revokedConductor403IsNeverBypassedOffline() = runTest {
    val store = InMemoryConductorStore()
    val api = FakeApi(httpFailure = ApiHttpException(403, "Your account has been suspended."))
    val engine = ScanEngine(api = api, store = store)

    var caught403 = false
    try {
      engine.scanTicket("http://localhost:5000", "jwt", "trip_1", "FMB-AAA111", "Harare", "dev-1")
    } catch (e: ApiHttpException) {
      caught403 = (e.statusCode == 403)
    }
    assertTrue("Expected HTTP 403 to surface immediately without offline bypass", caught403)
  }
}
