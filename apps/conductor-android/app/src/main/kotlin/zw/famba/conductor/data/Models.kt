package zw.famba.conductor.data

import kotlinx.serialization.Serializable

@Serializable
data class ApiEnvelope<T>(
  val success: Boolean = false,
  val message: String? = null,
  val data: T? = null,
)

@Serializable
data class LoginRequest(
  val email: String,
  val password: String,
)

@Serializable
data class AuthUser(
  val id: String,
  val email: String,
  val firstName: String = "",
  val lastName: String = "",
  val phone: String? = null,
  val role: String,
) {
  val fullName: String
    get() = listOf(firstName, lastName).filter { it.isNotBlank() }.joinToString(" ").ifBlank { email }
}

@Serializable
data class LoginResponseData(
  val user: AuthUser,
  val accessToken: String,
  val refreshToken: String? = null,
)

@Serializable
data class RefreshTokenRequest(
  val refreshToken: String,
)

@Serializable
data class RefreshResponseData(
  val accessToken: String,
  val refreshToken: String? = null,
)

@Serializable
data class BusStopDto(
  val id: String = "",
  val stopOrder: Int = 0,
  val stopName: String = "",
  val cityName: String? = null,
  val city: String? = null,
  val boardingPoint: String? = null,
  val offsetMinutes: Int = 0,
) {
  val displayName: String
    get() = stopName.ifBlank { cityName.orEmpty() }.ifBlank { city.orEmpty() }
}

@Serializable
data class BusRouteSummaryDto(
  val id: String = "",
  val name: String = "",
  val stops: List<BusStopDto> = emptyList(),
)

@Serializable
data class BusVehicleDto(
  val id: String = "",
  val name: String = "",
  val fleetNumber: String? = null,
  val registrationNumber: String? = null,
)

@Serializable
data class TripCountsDto(
  val paid: Int = 0,
  val boarded: Int = 0,
  val remainingToBoard: Int = 0,
)

@Serializable
data class ConductorTripSummaryDto(
  val id: String,
  val tripCode: String,
  val serviceDate: String = "",
  val departureTime: String = "",
  val estimatedArrivalTime: String? = null,
  val status: String = "SCHEDULED",
  val onlineSeatCap: Int = 0,
  val totalCapacity: Int = 0,
  val route: BusRouteSummaryDto? = null,
  val bus: BusVehicleDto? = null,
  val counts: TripCountsDto = TripCountsDto(),
)

@Serializable
data class VerificationKeyDto(
  val algorithm: String = "Ed25519",
  val tokenVersion: String = "FMB2",
  val publicKeyPem: String = "",
  val publicKeyRawBase64Url: String = "",
)

@Serializable
data class ManifestTripDto(
  val id: String,
  val tripCode: String,
  val serviceDate: String = "",
  val departureTime: String = "",
  val estimatedArrivalTime: String? = null,
  val status: String = "SCHEDULED",
  val onlineSeatCap: Int = 0,
  val totalCapacity: Int = 0,
  val routeName: String? = null,
  val busName: String? = null,
  val fleetNumber: String? = null,
  val registrationNumber: String? = null,
  val stops: List<BusStopDto> = emptyList(),
)

@Serializable
data class ManifestTicketDto(
  val id: String,
  val ticketCode: String,
  val qrToken: String = "",
  val passengerName: String = "",
  val passengerPhone: String = "",
  val passengerIdLast4: String? = null,
  val originStopOrder: Int = 0,
  val destinationStopOrder: Int = 0,
  val originStopName: String = "",
  val destinationStopName: String = "",
  val status: String = "PAID",
  val boardedAt: String? = null,
  val boardedStopName: String? = null,
)

@Serializable
data class StopSummaryDto(
  val stopOrder: Int = 0,
  val stopName: String = "",
  val boardingCount: Int = 0,
  val alightingCount: Int = 0,
  val boardedSoFar: Int = 0,
)

@Serializable
data class TripManifestResponseDto(
  val syncedAt: String = "",
  val manifestVersion: Int = 1,
  val verificationKey: VerificationKeyDto? = null,
  val trip: ManifestTripDto,
  val counts: TripCountsDto = TripCountsDto(),
  val tickets: List<ManifestTicketDto> = emptyList(),
  val stopSummaries: List<StopSummaryDto> = emptyList(),
)

@Serializable
data class ScanTicketRequest(
  val qrToken: String? = null,
  val ticketCode: String? = null,
  val stopName: String? = null,
  val deviceId: String? = null,
  val clientScanId: String,
  val lateOriginOverride: Boolean = false,
  val auditNote: String? = null,
)

@Serializable
data class TripLifecycleRequest(
  val action: String,
  val stopName: String? = null,
  val delayMinutes: Int? = null,
  val note: String? = null,
)

@Serializable
data class TripLifecycleResponseDto(
  val tripId: String = "",
  val status: String = "SCHEDULED",
  val manifestVersion: Int = 1,
)

@Serializable
data class ScanTicketSnapshotDto(
  val id: String = "",
  val ticketCode: String = "",
  val passengerName: String = "",
  val passengerPhone: String = "",
  val originStopName: String = "",
  val destinationStopName: String = "",
  val boardedAt: String? = null,
  val boardedStopName: String? = null,
  val expectedRouteName: String? = null,
  val expectedServiceDate: String? = null,
  val expectedDepartureTime: String? = null,
  val expectedTripCode: String? = null,
)

@Serializable
data class ScanVerdictDto(
  val valid: Boolean = false,
  val result: String = "NOT_FOUND",
  val message: String = "",
  val idempotentReplay: Boolean = false,
  val conflict: Boolean = false,
  val wasOfflineVerified: Boolean = false,
  val requiresLateOriginConfirmation: Boolean = false,
  val pendingRawInput: String? = null,
  val ticket: ScanTicketSnapshotDto? = null,
)

@Serializable
data class OfflineScanPayloadItem(
  val clientScanId: String,
  val qrToken: String? = null,
  val ticketCode: String? = null,
  val scannedAt: String,
  val stopName: String? = null,
  val deviceId: String? = null,
  val lateOriginOverride: Boolean = false,
  val auditNote: String? = null,
)

@Serializable
data class SyncScansRequest(
  val scans: List<OfflineScanPayloadItem>,
)

@Serializable
data class SyncScanResultItem(
  val clientScanId: String? = null,
  val valid: Boolean = false,
  val result: String = "",
  val message: String = "",
  val idempotentReplay: Boolean = false,
  val conflict: Boolean = false,
)

@Serializable
data class SyncScansResponseDto(
  val results: List<SyncScanResultItem> = emptyList(),
  val syncedCount: Int = 0,
  val replayedCount: Int = 0,
  val conflictCount: Int = 0,
)

@Serializable
data class FmbQrPayload(
  val t: String,
  val tr: String,
  val c: String,
  val o: Int,
  val d: Int,
)

data class PendingScanRecord(
  val clientScanId: String,
  val tripId: String,
  val qrToken: String?,
  val ticketCode: String?,
  val scannedAtIso: String,
  val stopName: String?,
  val deviceId: String,
  val localVerdict: String,
  val synced: Boolean = false,
  val conflict: Boolean = false,
)

data class CachedTripManifest(
  val trip: ManifestTripDto,
  val verificationKey: VerificationKeyDto?,
  val syncedAt: String,
  val manifestVersion: Int,
  val tickets: List<ManifestTicketDto>,
  val stopSummaries: List<StopSummaryDto>,
)
