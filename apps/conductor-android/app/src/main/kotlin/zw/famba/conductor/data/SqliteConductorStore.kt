package zw.famba.conductor.data

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json

class SqliteConductorStore(context: Context) :
  SQLiteOpenHelper(context.applicationContext, DB_NAME, null, DB_VERSION),
  ConductorLocalStore {

  private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }

  override fun onConfigure(db: SQLiteDatabase) {
    super.onConfigure(db)
    db.enableWriteAheadLogging()
  }

  override fun onCreate(db: SQLiteDatabase) {
    db.execSQL(
      """
      CREATE TABLE cached_trip_summaries (
        trip_id TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
      """.trimIndent(),
    )

    db.execSQL(
      """
      CREATE TABLE cached_manifests (
        trip_id TEXT PRIMARY KEY,
        trip_json TEXT NOT NULL,
        verification_key_json TEXT,
        stop_summaries_json TEXT NOT NULL,
        synced_at TEXT NOT NULL,
        manifest_version INTEGER NOT NULL
      )
      """.trimIndent(),
    )

    db.execSQL(
      """
      CREATE TABLE manifest_tickets (
        ticket_id TEXT PRIMARY KEY,
        trip_id TEXT NOT NULL,
        ticket_code TEXT NOT NULL,
        qr_token TEXT NOT NULL,
        passenger_name TEXT NOT NULL,
        passenger_phone TEXT NOT NULL,
        passenger_id_last4 TEXT,
        origin_stop_order INTEGER NOT NULL,
        destination_stop_order INTEGER NOT NULL,
        origin_stop_name TEXT NOT NULL,
        destination_stop_name TEXT NOT NULL,
        status TEXT NOT NULL,
        boarded_at TEXT,
        boarded_stop_name TEXT
      )
      """.trimIndent(),
    )

    db.execSQL("CREATE INDEX idx_manifest_tickets_trip_code ON manifest_tickets(trip_id, ticket_code)")
    db.execSQL("CREATE INDEX idx_manifest_tickets_trip_qr ON manifest_tickets(trip_id, qr_token)")

    db.execSQL(
      """
      CREATE TABLE pending_scans (
        client_scan_id TEXT PRIMARY KEY,
        trip_id TEXT NOT NULL,
        qr_token TEXT,
        ticket_code TEXT,
        scanned_at_iso TEXT NOT NULL,
        stop_name TEXT,
        device_id TEXT NOT NULL,
        local_verdict TEXT NOT NULL,
        synced INTEGER NOT NULL DEFAULT 0,
        conflict INTEGER NOT NULL DEFAULT 0
      )
      """.trimIndent(),
    )

    db.execSQL("CREATE INDEX idx_pending_scans_trip_synced ON pending_scans(trip_id, synced, scanned_at_iso)")
  }

  override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
    db.execSQL("DROP TABLE IF EXISTS cached_trip_summaries")
    db.execSQL("DROP TABLE IF EXISTS cached_manifests")
    db.execSQL("DROP TABLE IF EXISTS manifest_tickets")
    db.execSQL("DROP TABLE IF EXISTS pending_scans")
    onCreate(db)
  }

  override fun saveTripSummaries(trips: List<ConductorTripSummaryDto>) {
    val db = writableDatabase
    db.beginTransaction()
    try {
      db.delete("cached_trip_summaries", null, null)
      val now = System.currentTimeMillis()
      for (trip in trips) {
        val values = ContentValues().apply {
          put("trip_id", trip.id)
          put("payload_json", json.encodeToString(ConductorTripSummaryDto.serializer(), trip))
          put("updated_at", now)
        }
        db.insertWithOnConflict("cached_trip_summaries", null, values, SQLiteDatabase.CONFLICT_REPLACE)
      }
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
  }

  override fun getTripSummaries(): List<ConductorTripSummaryDto> {
    val result = mutableListOf<ConductorTripSummaryDto>()
    readableDatabase.rawQuery("SELECT payload_json FROM cached_trip_summaries ORDER BY updated_at DESC", null).use { cursor ->
      while (cursor.moveToNext()) {
        runCatching {
          json.decodeFromString(ConductorTripSummaryDto.serializer(), cursor.getString(0))
        }.getOrNull()?.let { result.add(it) }
      }
    }
    return result
  }

  override fun saveManifest(manifest: TripManifestResponseDto) {
    val db = writableDatabase
    db.beginTransaction()
    try {
      // Preserve any locally boarded status that still has an unsynced scan waiting in queue
      val unsyncedCodes = mutableSetOf<String>()
      val unsyncedTokens = mutableSetOf<String>()
      db.rawQuery(
        "SELECT ticket_code, qr_token FROM pending_scans WHERE trip_id = ? AND synced = 0 AND local_verdict = 'VALID_BOARDED'",
        arrayOf(manifest.trip.id),
      ).use { c ->
        while (c.moveToNext()) {
          c.getString(0)?.uppercase()?.let { unsyncedCodes.add(it) }
          c.getString(1)?.let { unsyncedTokens.add(it) }
        }
      }

      val meta = ContentValues().apply {
        put("trip_id", manifest.trip.id)
        put("trip_json", json.encodeToString(ManifestTripDto.serializer(), manifest.trip))
        put(
          "verification_key_json",
          manifest.verificationKey?.let { json.encodeToString(VerificationKeyDto.serializer(), it) },
        )
        put(
          "stop_summaries_json",
          json.encodeToString(ListSerializer(StopSummaryDto.serializer()), manifest.stopSummaries),
        )
        put("synced_at", manifest.syncedAt)
        put("manifest_version", manifest.manifestVersion)
      }
      db.insertWithOnConflict("cached_manifests", null, meta, SQLiteDatabase.CONFLICT_REPLACE)

      db.delete("manifest_tickets", "trip_id = ?", arrayOf(manifest.trip.id))
      for (t in manifest.tickets) {
        val locallyPendingBoarded =
          t.status == "PAID" && (unsyncedCodes.contains(t.ticketCode.uppercase()) || unsyncedTokens.contains(t.qrToken))

        val tv = ContentValues().apply {
          put("ticket_id", t.id)
          put("trip_id", manifest.trip.id)
          put("ticket_code", t.ticketCode.uppercase())
          put("qr_token", t.qrToken)
          put("passenger_name", t.passengerName)
          put("passenger_phone", t.passengerPhone)
          put("passenger_id_last4", t.passengerIdLast4)
          put("origin_stop_order", t.originStopOrder)
          put("destination_stop_order", t.destinationStopOrder)
          put("origin_stop_name", t.originStopName)
          put("destination_stop_name", t.destinationStopName)
          put("status", if (locallyPendingBoarded) "BOARDED" else t.status)
          put("boarded_at", t.boardedAt)
          put("boarded_stop_name", t.boardedStopName)
        }
        db.insertWithOnConflict("manifest_tickets", null, tv, SQLiteDatabase.CONFLICT_REPLACE)
      }

      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
  }

  override fun getManifest(tripId: String): CachedTripManifest? {
    val db = readableDatabase
    var tripDto: ManifestTripDto? = null
    var verificationKey: VerificationKeyDto? = null
    var stopSummaries: List<StopSummaryDto> = emptyList()
    var syncedAt = ""
    var manifestVersion = 1

    db.rawQuery(
      "SELECT trip_json, verification_key_json, stop_summaries_json, synced_at, manifest_version FROM cached_manifests WHERE trip_id = ?",
      arrayOf(tripId),
    ).use { cursor ->
      if (!cursor.moveToFirst()) return null
      tripDto = json.decodeFromString(ManifestTripDto.serializer(), cursor.getString(0))
      val keyJson = cursor.getString(1)
      if (!keyJson.isNullOrBlank()) {
        verificationKey = json.decodeFromString(VerificationKeyDto.serializer(), keyJson)
      }
      stopSummaries = json.decodeFromString(ListSerializer(StopSummaryDto.serializer()), cursor.getString(2))
      syncedAt = cursor.getString(3)
      manifestVersion = cursor.getInt(4)
    }

    val tickets = mutableListOf<ManifestTicketDto>()
    db.rawQuery(
      """
      SELECT ticket_id, ticket_code, qr_token, passenger_name, passenger_phone, passenger_id_last4,
             origin_stop_order, destination_stop_order, origin_stop_name, destination_stop_name,
             status, boarded_at, boarded_stop_name
      FROM manifest_tickets
      WHERE trip_id = ?
      ORDER BY origin_stop_order ASC, passenger_name ASC
      """.trimIndent(),
      arrayOf(tripId),
    ).use { cursor ->
      while (cursor.moveToNext()) {
        tickets.add(cursorToTicket(cursor))
      }
    }

    val safeTrip = tripDto ?: return null
    val computedStops = recomputeStopSummaries(safeTrip.stops, tickets, stopSummaries)

    return CachedTripManifest(
      trip = safeTrip,
      verificationKey = verificationKey,
      syncedAt = syncedAt,
      manifestVersion = manifestVersion,
      tickets = tickets,
      stopSummaries = computedStops,
    )
  }

  override fun getCachedManifestTripIds(): Set<String> {
    val ids = mutableSetOf<String>()
    readableDatabase.rawQuery("SELECT trip_id FROM cached_manifests", null).use { cursor ->
      while (cursor.moveToNext()) {
        ids.add(cursor.getString(0))
      }
    }
    return ids
  }

  override fun updateManifestTripStatus(tripId: String, status: String) {
    val existing = getManifest(tripId) ?: return
    val updatedTrip = existing.trip.copy(status = status)
    val values = ContentValues().apply {
      put("trip_json", json.encodeToString(ManifestTripDto.serializer(), updatedTrip))
    }
    writableDatabase.update("cached_manifests", values, "trip_id = ?", arrayOf(tripId))
  }

  override fun findTicketByQrOrCode(tripId: String, rawInput: String): ManifestTicketDto? {
    val trimmed = rawInput.trim()
    val upper = trimmed.uppercase()
    readableDatabase.rawQuery(
      """
      SELECT ticket_id, ticket_code, qr_token, passenger_name, passenger_phone, passenger_id_last4,
             origin_stop_order, destination_stop_order, origin_stop_name, destination_stop_name,
             status, boarded_at, boarded_stop_name
      FROM manifest_tickets
      WHERE trip_id = ? AND (qr_token = ? OR ticket_code = ?)
      LIMIT 1
      """.trimIndent(),
      arrayOf(tripId, trimmed, upper),
    ).use { cursor ->
      return if (cursor.moveToFirst()) cursorToTicket(cursor) else null
    }
  }

  override fun markTicketBoardedLocally(
    tripId: String,
    ticketId: String,
    boardedAtIso: String,
    boardedStopName: String?,
  ) {
    val values = ContentValues().apply {
      put("status", "BOARDED")
      put("boarded_at", boardedAtIso)
      put("boarded_stop_name", boardedStopName)
    }
    writableDatabase.update(
      "manifest_tickets",
      values,
      "trip_id = ? AND ticket_id = ?",
      arrayOf(tripId, ticketId),
    )
  }

  override fun insertOrIgnorePendingScan(record: PendingScanRecord): Boolean {
    val values = ContentValues().apply {
      put("client_scan_id", record.clientScanId)
      put("trip_id", record.tripId)
      put("qr_token", record.qrToken)
      put("ticket_code", record.ticketCode?.uppercase())
      put("scanned_at_iso", record.scannedAtIso)
      put("stop_name", record.stopName)
      put("device_id", record.deviceId)
      put("local_verdict", record.localVerdict)
      put("synced", if (record.synced) 1 else 0)
      put("conflict", if (record.conflict) 1 else 0)
    }
    val rowId = writableDatabase.insertWithOnConflict(
      "pending_scans",
      null,
      values,
      SQLiteDatabase.CONFLICT_IGNORE,
    )
    return rowId != -1L
  }

  override fun hasPendingScanForTokenOrCode(tripId: String, qrToken: String?, ticketCode: String?): Boolean {
    val cleanToken = qrToken?.trim().orEmpty()
    val cleanCode = ticketCode?.trim()?.uppercase().orEmpty()
    if (cleanToken.isEmpty() && cleanCode.isEmpty()) return false

    readableDatabase.rawQuery(
      """
      SELECT COUNT(1) FROM pending_scans
      WHERE trip_id = ? AND local_verdict = 'VALID_BOARDED'
        AND ((? != '' AND qr_token = ?) OR (? != '' AND ticket_code = ?))
      """.trimIndent(),
      arrayOf(tripId, cleanToken, cleanToken, cleanCode, cleanCode),
    ).use { cursor ->
      return cursor.moveToFirst() && cursor.getInt(0) > 0
    }
  }

  override fun getUnsyncedScans(tripId: String): List<PendingScanRecord> {
    val list = mutableListOf<PendingScanRecord>()
    readableDatabase.rawQuery(
      """
      SELECT client_scan_id, trip_id, qr_token, ticket_code, scanned_at_iso, stop_name, device_id, local_verdict, synced, conflict
      FROM pending_scans
      WHERE trip_id = ? AND synced = 0
      ORDER BY scanned_at_iso ASC
      """.trimIndent(),
      arrayOf(tripId),
    ).use { cursor ->
      while (cursor.moveToNext()) {
        list.add(
          PendingScanRecord(
            clientScanId = cursor.getString(0),
            tripId = cursor.getString(1),
            qrToken = cursor.getString(2),
            ticketCode = cursor.getString(3),
            scannedAtIso = cursor.getString(4),
            stopName = cursor.getString(5),
            deviceId = cursor.getString(6),
            localVerdict = cursor.getString(7),
            synced = cursor.getInt(8) == 1,
            conflict = cursor.getInt(9) == 1,
          ),
        )
      }
    }
    return list
  }

  override fun getUnsyncedScanCount(tripId: String): Int {
    readableDatabase.rawQuery(
      "SELECT COUNT(1) FROM pending_scans WHERE trip_id = ? AND synced = 0",
      arrayOf(tripId),
    ).use { cursor ->
      return if (cursor.moveToFirst()) cursor.getInt(0) else 0
    }
  }

  override fun getTotalUnsyncedScanCount(): Int {
    readableDatabase.rawQuery(
      "SELECT COUNT(1) FROM pending_scans WHERE synced = 0",
      null,
    ).use { cursor ->
      return if (cursor.moveToFirst()) cursor.getInt(0) else 0
    }
  }

  override fun getTripIdsWithPendingScans(): List<String> {
    val ids = mutableListOf<String>()
    readableDatabase.rawQuery(
      "SELECT DISTINCT trip_id FROM pending_scans WHERE synced = 0",
      null,
    ).use { cursor ->
      while (cursor.moveToNext()) {
        ids.add(cursor.getString(0))
      }
    }
    return ids
  }

  override fun markPendingScansSynced(results: List<SyncScanResultItem>) {
    val db = writableDatabase
    db.beginTransaction()
    try {
      for (item in results) {
        val id = item.clientScanId ?: continue
        val values = ContentValues().apply {
          put("synced", 1)
          put("conflict", if (item.conflict) 1 else 0)
        }
        db.update("pending_scans", values, "client_scan_id = ?", arrayOf(id))
      }
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
  }

  override fun clearAll() {
    val db = writableDatabase
    db.beginTransaction()
    try {
      db.delete("cached_trip_summaries", null, null)
      db.delete("cached_manifests", null, null)
      db.delete("manifest_tickets", null, null)
      db.delete("pending_scans", null, null)
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
  }

  private fun cursorToTicket(cursor: android.database.Cursor): ManifestTicketDto {
    return ManifestTicketDto(
      id = cursor.getString(0),
      ticketCode = cursor.getString(1),
      qrToken = cursor.getString(2),
      passengerName = cursor.getString(3),
      passengerPhone = cursor.getString(4),
      passengerIdLast4 = cursor.getString(5),
      originStopOrder = cursor.getInt(6),
      destinationStopOrder = cursor.getInt(7),
      originStopName = cursor.getString(8),
      destinationStopName = cursor.getString(9),
      status = cursor.getString(10),
      boardedAt = cursor.getString(11),
      boardedStopName = cursor.getString(12),
    )
  }

  private fun recomputeStopSummaries(
    stops: List<BusStopDto>,
    tickets: List<ManifestTicketDto>,
    fallback: List<StopSummaryDto>,
  ): List<StopSummaryDto> {
    if (stops.isEmpty()) return fallback
    return stops.sortedBy { it.stopOrder }.map { stop ->
      val boarding = tickets.count { it.originStopOrder == stop.stopOrder }
      val alighting = tickets.count { it.destinationStopOrder == stop.stopOrder }
      val boardedSoFar = tickets.count {
        it.originStopOrder == stop.stopOrder && (it.status == "BOARDED" || it.status == "ALIGHTED")
      }
      StopSummaryDto(
        stopOrder = stop.stopOrder,
        stopName = stop.stopName,
        boardingCount = boarding,
        alightingCount = alighting,
        boardedSoFar = boardedSoFar,
      )
    }
  }

  companion object {
    private const val DB_NAME = "famba_conductor_offline.db"
    private const val DB_VERSION = 1
  }
}
