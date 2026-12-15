package zw.famba.conductor.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit

class ApiHttpException(
  val statusCode: Int,
  override val message: String,
) : Exception(message)

interface FambaConductorApi {
  suspend fun login(baseUrl: String, email: String, password: String): LoginResponseData
  suspend fun refreshSession(baseUrl: String, refreshToken: String): RefreshResponseData
  suspend fun fetchAssignedTrips(baseUrl: String, token: String): List<ConductorTripSummaryDto>
  suspend fun fetchTripManifest(baseUrl: String, token: String, tripId: String): TripManifestResponseDto
  suspend fun scanTicketOnline(
    baseUrl: String,
    token: String,
    tripId: String,
    request: ScanTicketRequest,
  ): ScanVerdictDto

  suspend fun syncOfflineScans(
    baseUrl: String,
    token: String,
    tripId: String,
    scans: List<OfflineScanPayloadItem>,
  ): SyncScansResponseDto

  suspend fun updateTripLifecycle(
    baseUrl: String,
    token: String,
    tripId: String,
    request: TripLifecycleRequest,
  ): TripLifecycleResponseDto
}

class OkHttpFambaApiClient : FambaConductorApi {

  private val json = Json {
    ignoreUnknownKeys = true
    encodeDefaults = true
    explicitNulls = false
  }

  private val jsonMediaType = "application/json; charset=utf-8".toMediaType()

  // Tight timeouts so conductors on weak highway signal fall back to offline verification promptly
  private val client: OkHttpClient = OkHttpClient.Builder()
    .connectTimeout(6, TimeUnit.SECONDS)
    .readTimeout(10, TimeUnit.SECONDS)
    .writeTimeout(10, TimeUnit.SECONDS)
    .build()

  override suspend fun login(baseUrl: String, email: String, password: String): LoginResponseData {
    val body = json.encodeToString(LoginRequest.serializer(), LoginRequest(email.trim(), password))
    val req = Request.Builder()
      .url("${baseUrl.trimEnd('/')}/api/auth/login")
      .post(body.toRequestBody(jsonMediaType))
      .build()
    return execute(req, LoginResponseData.serializer())
  }

  override suspend fun refreshSession(baseUrl: String, refreshToken: String): RefreshResponseData {
    val body = json.encodeToString(RefreshTokenRequest.serializer(), RefreshTokenRequest(refreshToken))
    val req = Request.Builder()
      .url("${baseUrl.trimEnd('/')}/api/auth/refresh")
      .post(body.toRequestBody(jsonMediaType))
      .build()
    return execute(req, RefreshResponseData.serializer())
  }

  override suspend fun fetchAssignedTrips(baseUrl: String, token: String): List<ConductorTripSummaryDto> {
    val req = Request.Builder()
      .url("${baseUrl.trimEnd('/')}/api/bus/conductor/trips")
      .header("Authorization", "Bearer $token")
      .get()
      .build()
    return execute(req, ListSerializer(ConductorTripSummaryDto.serializer()))
  }

  override suspend fun fetchTripManifest(
    baseUrl: String,
    token: String,
    tripId: String,
  ): TripManifestResponseDto {
    val req = Request.Builder()
      .url("${baseUrl.trimEnd('/')}/api/bus/conductor/trips/$tripId/manifest")
      .header("Authorization", "Bearer $token")
      .get()
      .build()
    return execute(req, TripManifestResponseDto.serializer())
  }

  override suspend fun scanTicketOnline(
    baseUrl: String,
    token: String,
    tripId: String,
    request: ScanTicketRequest,
  ): ScanVerdictDto {
    val body = json.encodeToString(ScanTicketRequest.serializer(), request)
    val req = Request.Builder()
      .url("${baseUrl.trimEnd('/')}/api/bus/conductor/trips/$tripId/scan")
      .header("Authorization", "Bearer $token")
      .post(body.toRequestBody(jsonMediaType))
      .build()
    return execute(req, ScanVerdictDto.serializer())
  }

  override suspend fun syncOfflineScans(
    baseUrl: String,
    token: String,
    tripId: String,
    scans: List<OfflineScanPayloadItem>,
  ): SyncScansResponseDto {
    val body = json.encodeToString(SyncScansRequest.serializer(), SyncScansRequest(scans))
    val req = Request.Builder()
      .url("${baseUrl.trimEnd('/')}/api/bus/conductor/trips/$tripId/sync-scans")
      .header("Authorization", "Bearer $token")
      .post(body.toRequestBody(jsonMediaType))
      .build()
    return execute(req, SyncScansResponseDto.serializer())
  }

  override suspend fun updateTripLifecycle(
    baseUrl: String,
    token: String,
    tripId: String,
    request: TripLifecycleRequest,
  ): TripLifecycleResponseDto {
    val body = json.encodeToString(TripLifecycleRequest.serializer(), request)
    val req = Request.Builder()
      .url("${baseUrl.trimEnd('/')}/api/bus/conductor/trips/$tripId/lifecycle")
      .header("Authorization", "Bearer $token")
      .patch(body.toRequestBody(jsonMediaType))
      .build()
    return execute(req, TripLifecycleResponseDto.serializer())
  }

  private suspend fun <T> execute(request: Request, dataSerializer: KSerializer<T>): T {
    return withContext(Dispatchers.IO) {
      client.newCall(request).execute().use { response ->
        val rawBody = response.body?.string().orEmpty()
        if (!response.isSuccessful) {
          val errorMsg = extractErrorMessage(rawBody) ?: "Request failed (HTTP ${response.code})."
          throw ApiHttpException(response.code, errorMsg)
        }
        val envelope = json.decodeFromString(ApiEnvelope.serializer(dataSerializer), rawBody)
        if (!envelope.success || envelope.data == null) {
          throw ApiHttpException(response.code, envelope.message ?: "Unexpected server response.")
        }
        envelope.data
      }
    }
  }

  private fun extractErrorMessage(rawBody: String): String? {
    if (rawBody.isBlank()) return null
    return runCatching {
      val env = json.decodeFromString(ApiEnvelope.serializer(kotlinx.serialization.json.JsonElement.serializer()), rawBody)
      env.message
    }.getOrNull()
  }
}
