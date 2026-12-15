package zw.famba.conductor.ui

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import zw.famba.conductor.data.ApiHttpException
import zw.famba.conductor.data.AuthUser
import zw.famba.conductor.data.CachedTripManifest
import zw.famba.conductor.data.ConductorLocalStore
import zw.famba.conductor.data.ConductorSessionStore
import zw.famba.conductor.data.ConductorTripSummaryDto
import zw.famba.conductor.data.FambaConductorApi
import zw.famba.conductor.data.ScanVerdictDto
import zw.famba.conductor.data.TripLifecycleRequest
import zw.famba.conductor.domain.ScanEngine
import java.io.IOException
import java.time.Duration
import java.time.Instant

enum class AppScreen {
  LOGIN,
  TRIPS,
  SCANNER,
}

enum class TripTimingStatus {
  OPEN,
  TOO_EARLY,
  CLOSED,
}

data class ConductorUiState(
  val screen: AppScreen = AppScreen.LOGIN,
  val baseUrl: String = ConductorSessionStore.DEFAULT_BASE_URL,
  val user: AuthUser? = null,
  val isLoading: Boolean = false,
  val errorMessage: String? = null,
  val infoBanner: String? = null,
  val isOfflineMode: Boolean = false,
  val trips: List<ConductorTripSummaryDto> = emptyList(),
  val cachedTripIds: Set<String> = emptySet(),
  val totalPendingOfflineScans: Int = 0,
  val activeManifest: CachedTripManifest? = null,
  val selectedStopName: String = "",
  val pendingOfflineScanCount: Int = 0,
  val lastVerdict: ScanVerdictDto? = null,
  val isScanning: Boolean = false,
  val isSyncing: Boolean = false,
  // DEC-27 Smart Time Guardrails & Lifecycle State
  val timingStatus: TripTimingStatus = TripTimingStatus.OPEN,
  val timingLockMessage: String? = null,
  val showLateDeparturePrompt: Boolean = false,
  val lateMinutesOverdue: Int = 0,
  val isTripMarkedDelayed: Boolean = false,
)

class ConductorViewModel(
  private val api: FambaConductorApi,
  private val store: ConductorLocalStore,
  private val sessionStore: ConductorSessionStore,
  private val scanEngine: ScanEngine,
) : ViewModel() {

  private val _uiState = MutableStateFlow(ConductorUiState())
  val uiState: StateFlow<ConductorUiState> = _uiState.asStateFlow()

  private val deviceId: String = sessionStore.getOrCreateDeviceId()
  private val refreshMutex = Mutex()
  private val syncMutex = Mutex()

  // Tracks trip IDs where conductor already confirmed "Bus is Delayed" so prompt never nags repeatedly
  private val delayedTripIds = mutableSetOf<String>()

  init {
    val savedBaseUrl = sessionStore.getBaseUrl()
    val savedToken = sessionStore.getAccessToken()
    val savedUser = sessionStore.getUser()

    if (!savedToken.isNullOrBlank() && savedUser != null) {
      val cachedTrips = store.getTripSummaries()
      _uiState.value = ConductorUiState(
        screen = AppScreen.TRIPS,
        baseUrl = savedBaseUrl,
        user = savedUser,
        trips = cachedTrips,
        cachedTripIds = store.getCachedManifestTripIds(),
        totalPendingOfflineScans = store.getTotalUnsyncedScanCount(),
      )
      refreshTrips()
    } else {
      _uiState.value = ConductorUiState(
        screen = AppScreen.LOGIN,
        baseUrl = savedBaseUrl,
      )
    }
  }

  private suspend fun <T> withFreshToken(block: suspend (baseUrl: String, accessToken: String) -> T): T {
    val baseUrl = sessionStore.getBaseUrl()
    val initialToken = sessionStore.getAccessToken()
      ?: throw ApiHttpException(401, "Session expired. Please sign in again.")

    return try {
      block(baseUrl, initialToken)
    } catch (e: ApiHttpException) {
      if (e.statusCode != 401) throw e

      val refreshedToken = refreshMutex.withLock {
        val currentToken = sessionStore.getAccessToken()
        if (!currentToken.isNullOrBlank() && currentToken != initialToken) {
          return@withLock currentToken
        }
        val refreshToken = sessionStore.getRefreshToken()
          ?: throw e
        val refreshed = api.refreshSession(baseUrl, refreshToken)
        sessionStore.updateTokens(refreshed.accessToken, refreshed.refreshToken)
        refreshed.accessToken
      }

      block(baseUrl, refreshedToken)
    }
  }

  private data class TimingEval(
    val status: TripTimingStatus,
    val lockMessage: String?,
    val showLatePrompt: Boolean,
    val lateMinutes: Int,
  )

  private fun evaluateTiming(manifest: CachedTripManifest?, selectedStopName: String): TimingEval {
    if (manifest == null) {
      return TimingEval(TripTimingStatus.OPEN, null, false, 0)
    }
    val hardLock = scanEngine.evaluateHardTimeLock(manifest)
    if (hardLock != null) {
      val status = if (hardLock.result == "TOO_EARLY") TripTimingStatus.TOO_EARLY else TripTimingStatus.CLOSED
      return TimingEval(status, hardLock.message, false, 0)
    }

    val tripId = manifest.trip.id
    if (delayedTripIds.contains(tripId)) {
      return TimingEval(TripTimingStatus.OPEN, null, false, 0)
    }

    // Check if >60 minutes past scheduled departure for the currently selected boarding stop
    val depInstant = runCatching { Instant.parse(manifest.trip.departureTime.trim()) }.getOrNull()
    if (depInstant != null) {
      val cleanSelected = parseStopLabel(selectedStopName).city
      val stopObj = manifest.trip.stops.firstOrNull {
        parseStopLabel(it.displayName).city.equals(cleanSelected, ignoreCase = true) ||
          it.displayName.equals(selectedStopName, ignoreCase = true)
      }
      val offsetMin = (stopObj?.offsetMinutes ?: 0).toLong()
      val stopScheduled = depInstant.plusSeconds(offsetMin * 60L)
      val overdueMinutes = Duration.between(stopScheduled, Instant.now()).toMinutes()
      if (overdueMinutes >= ScanEngine.LATE_DEPARTURE_PROMPT_MINUTES) {
        return TimingEval(
          status = TripTimingStatus.OPEN,
          lockMessage = null,
          showLatePrompt = true,
          lateMinutes = overdueMinutes.toInt(),
        )
      }
    }
    return TimingEval(TripTimingStatus.OPEN, null, false, 0)
  }

  fun updateBaseUrl(url: String) {
    sessionStore.setBaseUrl(url)
    _uiState.update { it.copy(baseUrl = sessionStore.getBaseUrl()) }
  }

  fun clearError() {
    _uiState.update { it.copy(errorMessage = null) }
  }

  fun clearInfoBanner() {
    _uiState.update { it.copy(infoBanner = null) }
  }

  fun login(email: String, password: String, serverUrl: String) {
    val cleanEmail = email.trim()
    if (cleanEmail.isEmpty() || password.isEmpty()) {
      _uiState.update { it.copy(errorMessage = "Enter your email address and password.") }
      return
    }
    sessionStore.setBaseUrl(serverUrl)
    val baseUrl = sessionStore.getBaseUrl()

    viewModelScope.launch {
      _uiState.update { it.copy(isLoading = true, errorMessage = null, baseUrl = baseUrl) }
      try {
        val result = api.login(baseUrl, cleanEmail, password)
        val allowedRoles = setOf("BUS_CONDUCTOR", "BUS_OPERATOR", "ADMIN")
        if (result.user.role !in allowedRoles) {
          _uiState.update {
            it.copy(
              isLoading = false,
              errorMessage = "This app is only for bus conductors and operators.",
            )
          }
          return@launch
        }

        sessionStore.saveSession(result.accessToken, result.refreshToken, result.user)
        _uiState.update {
          it.copy(
            screen = AppScreen.TRIPS,
            user = result.user,
            isLoading = false,
            errorMessage = null,
          )
        }
        refreshTrips()
      } catch (e: ApiHttpException) {
        _uiState.update { it.copy(isLoading = false, errorMessage = e.message) }
      } catch (_: IOException) {
        _uiState.update {
          it.copy(
            isLoading = false,
            errorMessage = "Cannot reach server at $baseUrl. Check internet or Connection Settings.",
          )
        }
      } catch (e: Exception) {
        _uiState.update { it.copy(isLoading = false, errorMessage = e.message ?: "Sign-in failed.") }
      }
    }
  }

  fun logout() {
    delayedTripIds.clear()
    sessionStore.clearSession()
    store.clearAll()
    _uiState.value = ConductorUiState(
      screen = AppScreen.LOGIN,
      baseUrl = sessionStore.getBaseUrl(),
    )
  }

  fun refreshTrips() {
    if (sessionStore.getAccessToken().isNullOrBlank()) return

    viewModelScope.launch {
      _uiState.update { it.copy(isLoading = true, errorMessage = null) }
      try {
        val trips = withFreshToken { baseUrl, token ->
          api.fetchAssignedTrips(baseUrl, token)
        }
        val (cachedIds, totalPending) = withContext(Dispatchers.IO) {
          store.saveTripSummaries(trips)
          store.getCachedManifestTripIds() to store.getTotalUnsyncedScanCount()
        }
        _uiState.update {
          it.copy(
            trips = trips,
            cachedTripIds = cachedIds,
            totalPendingOfflineScans = totalPending,
            isLoading = false,
            isOfflineMode = false,
            errorMessage = null,
          )
        }
        preloadUpcomingManifests(trips)
        onNetworkRestored()
      } catch (e: ApiHttpException) {
        if (e.statusCode == 401 || e.statusCode == 403) {
          handleSessionRevoked(e.message)
        } else {
          _uiState.update { it.copy(isLoading = false, errorMessage = e.message) }
        }
      } catch (_: IOException) {
        val (cached, cachedIds, totalPending) = withContext(Dispatchers.IO) {
          Triple(
            store.getTripSummaries(),
            store.getCachedManifestTripIds(),
            store.getTotalUnsyncedScanCount(),
          )
        }
        _uiState.update {
          it.copy(
            trips = cached,
            cachedTripIds = cachedIds,
            totalPendingOfflineScans = totalPending,
            isLoading = false,
            isOfflineMode = true,
            infoBanner = "Offline mode — showing saved trips.",
          )
        }
      }
    }
  }

  private fun preloadUpcomingManifests(trips: List<ConductorTripSummaryDto>) {
    val today = todayHarareDate()
    val tomorrow = today.plusDays(1)
    val candidates = trips
      .filter { trip ->
        val d = parseServiceDate(trip.serviceDate)
        (trip.status == "SCHEDULED" || trip.status == "BOARDING") &&
          (d == null || d == today || d == tomorrow)
      }
      .take(4)
    if (candidates.isEmpty()) return

    viewModelScope.launch(Dispatchers.IO) {
      for (trip in candidates) {
        runCatching {
          val manifestResp = withFreshToken { baseUrl, token ->
            api.fetchTripManifest(baseUrl, token, trip.id)
          }
          store.saveManifest(manifestResp)
          val updatedIds = store.getCachedManifestTripIds()
          _uiState.update { it.copy(cachedTripIds = updatedIds) }
        }
      }
    }
  }

  fun openTrip(tripId: String) {
    if (sessionStore.getAccessToken().isNullOrBlank()) return

    viewModelScope.launch {
      _uiState.update { it.copy(isLoading = true, errorMessage = null, lastVerdict = null) }
      try {
        val manifestResp = withFreshToken { baseUrl, token ->
          api.fetchTripManifest(baseUrl, token, tripId)
        }
        val cached = withContext(Dispatchers.IO) {
          store.saveManifest(manifestResp)
          store.getManifest(tripId)
        }
        val (pendingCount, totalPending, cachedIds) = withContext(Dispatchers.IO) {
          Triple(
            store.getUnsyncedScanCount(tripId),
            store.getTotalUnsyncedScanCount(),
            store.getCachedManifestTripIds(),
          )
        }
        val defaultStop = cached?.trip?.stops?.firstOrNull()?.displayName
          ?.let { parseStopLabel(it).city.ifBlank { it } }
          .orEmpty()
        val timing = evaluateTiming(cached, defaultStop)

        _uiState.update {
          it.copy(
            screen = AppScreen.SCANNER,
            activeManifest = cached,
            cachedTripIds = cachedIds,
            selectedStopName = defaultStop,
            pendingOfflineScanCount = pendingCount,
            totalPendingOfflineScans = totalPending,
            isLoading = false,
            isOfflineMode = false,
            timingStatus = timing.status,
            timingLockMessage = timing.lockMessage,
            showLateDeparturePrompt = timing.showLatePrompt,
            lateMinutesOverdue = timing.lateMinutes,
            isTripMarkedDelayed = delayedTripIds.contains(tripId),
            infoBanner = if (timing.status == TripTimingStatus.OPEN) {
              "Manifest synced — ready for online & offline boarding."
            } else {
              null
            },
          )
        }
      } catch (e: ApiHttpException) {
        if (e.statusCode == 401 || e.statusCode == 403) {
          handleSessionRevoked(e.message)
        } else {
          _uiState.update { it.copy(isLoading = false, errorMessage = e.message) }
        }
      } catch (_: IOException) {
        val cached = withContext(Dispatchers.IO) { store.getManifest(tripId) }
        if (cached != null) {
          val pendingCount = withContext(Dispatchers.IO) { store.getUnsyncedScanCount(tripId) }
          val defaultStop = cached.trip.stops.firstOrNull()?.displayName
            ?.let { parseStopLabel(it).city.ifBlank { it } }
            .orEmpty()
          val timing = evaluateTiming(cached, defaultStop)
          _uiState.update {
            it.copy(
              screen = AppScreen.SCANNER,
              activeManifest = cached,
              selectedStopName = defaultStop,
              pendingOfflineScanCount = pendingCount,
              isLoading = false,
              isOfflineMode = true,
              timingStatus = timing.status,
              timingLockMessage = timing.lockMessage,
              showLateDeparturePrompt = timing.showLatePrompt,
              lateMinutesOverdue = timing.lateMinutes,
              isTripMarkedDelayed = delayedTripIds.contains(tripId),
              infoBanner = "Offline mode — using saved manifest.",
            )
          }
        } else {
          _uiState.update {
            it.copy(
              isLoading = false,
              errorMessage = "No offline manifest saved for this trip yet. Connect briefly to download it first.",
            )
          }
        }
      }
    }
  }

  fun backToTrips() {
    _uiState.update {
      it.copy(
        screen = AppScreen.TRIPS,
        lastVerdict = null,
        showLateDeparturePrompt = false,
        errorMessage = null,
      )
    }
    refreshTrips()
  }

  fun selectStop(stopName: String) {
    val manifest = _uiState.value.activeManifest
    val timing = evaluateTiming(manifest, stopName)
    _uiState.update {
      it.copy(
        selectedStopName = stopName,
        timingStatus = timing.status,
        timingLockMessage = timing.lockMessage,
        showLateDeparturePrompt = timing.showLatePrompt,
        lateMinutesOverdue = timing.lateMinutes,
      )
    }
  }

  fun dismissLateDeparturePrompt() {
    _uiState.update { it.copy(showLateDeparturePrompt = false) }
  }

  /**
   * DEC-27: Conductor confirms bus is running delayed — logs delay to server (best-effort)
   * and unlocks scanning for the remainder of the shift without nagging again.
   */
  fun markTripDelayed() {
    val manifest = _uiState.value.activeManifest ?: return
    val tripId = manifest.trip.id
    val overdue = _uiState.value.lateMinutesOverdue
    delayedTripIds.add(tripId)

    _uiState.update {
      it.copy(
        showLateDeparturePrompt = false,
        isTripMarkedDelayed = true,
        infoBanner = "Bus marked delayed — boarding unlocked for this trip.",
      )
    }

    viewModelScope.launch(Dispatchers.IO) {
      runCatching {
        withFreshToken { baseUrl, token ->
          api.updateTripLifecycle(
            baseUrl = baseUrl,
            token = token,
            tripId = tripId,
            request = TripLifecycleRequest(
              action = "MARK_DELAYED",
              stopName = _uiState.value.selectedStopName.ifBlank { null },
              delayMinutes = overdue.coerceAtLeast(15),
              note = "Conductor confirmed road/rank delay",
            ),
          )
        }
      }
    }
  }

  /**
   * DEC-27: Advances active boarding stop to the next town along the route and records DEPARTED status.
   */
  fun departCurrentStopToNext() {
    val manifest = _uiState.value.activeManifest ?: return
    val stops = manifest.trip.stops.sortedBy { it.stopOrder }
    if (stops.size < 2) return

    val currentClean = parseStopLabel(_uiState.value.selectedStopName).city
    val currentIdx = stops.indexOfFirst {
      parseStopLabel(it.displayName).city.equals(currentClean, ignoreCase = true) ||
        it.displayName.equals(_uiState.value.selectedStopName, ignoreCase = true)
    }.coerceAtLeast(0)

    if (currentIdx >= stops.lastIndex) {
      completeActiveTrip()
      return
    }

    val nextStopName = parseStopLabel(stops[currentIdx + 1].displayName).city.ifBlank {
      stops[currentIdx + 1].displayName
    }
    val tripId = manifest.trip.id
    val timing = evaluateTiming(manifest, nextStopName)

    _uiState.update {
      it.copy(
        selectedStopName = nextStopName,
        showLateDeparturePrompt = timing.showLatePrompt,
        lateMinutesOverdue = timing.lateMinutes,
        infoBanner = "Departed — active stop is now $nextStopName.",
      )
    }

    viewModelScope.launch(Dispatchers.IO) {
      runCatching {
        store.updateManifestTripStatus(tripId, "DEPARTED")
        withFreshToken { baseUrl, token ->
          api.updateTripLifecycle(
            baseUrl = baseUrl,
            token = token,
            tripId = tripId,
            request = TripLifecycleRequest(
              action = "ADVANCE_STOP",
              stopName = nextStopName,
            ),
          )
        }
      }
    }
  }

  /**
   * DEC-27: Marks trip COMPLETED locally and on server — permanently closes boarding for this trip.
   */
  fun completeActiveTrip() {
    val manifest = _uiState.value.activeManifest ?: return
    val tripId = manifest.trip.id

    viewModelScope.launch {
      withContext(Dispatchers.IO) {
        store.updateManifestTripStatus(tripId, "COMPLETED")
      }
      val updatedManifest = withContext(Dispatchers.IO) { store.getManifest(tripId) }
      _uiState.update {
        it.copy(
          activeManifest = updatedManifest ?: it.activeManifest,
          showLateDeparturePrompt = false,
          lastVerdict = null,
          timingStatus = TripTimingStatus.CLOSED,
          timingLockMessage = "This trip has been marked completed. Boarding is closed.",
          infoBanner = "Trip completed — boarding closed.",
        )
      }

      withContext(Dispatchers.IO) {
        runCatching {
          withFreshToken { baseUrl, token ->
            api.updateTripLifecycle(
              baseUrl = baseUrl,
              token = token,
              tripId = tripId,
              request = TripLifecycleRequest(action = "COMPLETE_TRIP"),
            )
          }
        }
      }
    }
  }

  fun toggleOfflineMode(forceOffline: Boolean) {
    _uiState.update {
      it.copy(
        isOfflineMode = forceOffline,
        infoBanner = if (forceOffline) "Offline mode active — scans save locally." else "Live online mode active.",
      )
    }
    if (!forceOffline) {
      onNetworkRestored()
    }
  }

  fun dismissVerdict() {
    _uiState.update { it.copy(lastVerdict = null) }
  }

  fun approvePendingLateOriginScan(onVerdictFeedback: (Boolean) -> Unit) {
    val raw = _uiState.value.lastVerdict?.pendingRawInput ?: return
    _uiState.update { it.copy(lastVerdict = null) }
    submitScan(rawInput = raw, allowLateOrigin = true, onVerdictFeedback = onVerdictFeedback)
  }

  fun rejectPendingLateOriginScan() {
    _uiState.update {
      it.copy(
        lastVerdict = null,
        infoBanner = "Late-origin passenger rejected.",
      )
    }
  }

  fun submitScan(
    rawInput: String,
    allowLateOrigin: Boolean = false,
    onVerdictFeedback: (Boolean) -> Unit,
  ) {
    val state = _uiState.value
    val tripId = state.activeManifest?.trip?.id ?: return
    if (sessionStore.getAccessToken().isNullOrBlank()) return
    if (state.isScanning) return

    viewModelScope.launch {
      _uiState.update { it.copy(isScanning = true, errorMessage = null) }
      try {
        val delayNote = if (state.isTripMarkedDelayed) "DELAYED_TRIP_BOARDING" else null
        val verdict = withContext(Dispatchers.IO) {
          withFreshToken { baseUrl, token ->
            scanEngine.scanTicket(
              baseUrl = baseUrl,
              token = token,
              tripId = tripId,
              rawInput = rawInput,
              stopName = state.selectedStopName.ifBlank { null },
              deviceId = deviceId,
              forceOffline = state.isOfflineMode,
              allowLateOrigin = allowLateOrigin,
              auditNote = delayNote,
            )
          }
        }
        val refreshedManifest = withContext(Dispatchers.IO) { store.getManifest(tripId) }
        val (pendingCount, totalPending) = withContext(Dispatchers.IO) {
          store.getUnsyncedScanCount(tripId) to store.getTotalUnsyncedScanCount()
        }

        // Only play success chime for genuine green boards; Amber confirmation plays neutral/warning feedback
        onVerdictFeedback(verdict.valid)
        _uiState.update {
          it.copy(
            isScanning = false,
            lastVerdict = verdict,
            activeManifest = refreshedManifest ?: it.activeManifest,
            pendingOfflineScanCount = pendingCount,
            totalPendingOfflineScans = totalPending,
            isOfflineMode = if (verdict.wasOfflineVerified) true else it.isOfflineMode,
          )
        }
      } catch (e: ApiHttpException) {
        onVerdictFeedback(false)
        if (e.statusCode == 401 || e.statusCode == 403) {
          handleSessionRevoked(e.message)
        } else {
          _uiState.update {
            it.copy(
              isScanning = false,
              lastVerdict = ScanVerdictDto(
                valid = false,
                result = "TRIP_CLOSED",
                message = e.message,
              ),
            )
          }
        }
      } catch (e: Exception) {
        onVerdictFeedback(false)
        _uiState.update {
          it.copy(
            isScanning = false,
            errorMessage = e.message ?: "Scan failed.",
          )
        }
      }
    }
  }

  fun onNetworkRestored() {
    if (sessionStore.getAccessToken().isNullOrBlank()) return

    viewModelScope.launch {
      val tripIds = withContext(Dispatchers.IO) { store.getTripIdsWithPendingScans() }
      if (tripIds.isEmpty()) return@launch

      syncMutex.withLock {
        _uiState.update { it.copy(isSyncing = true) }
        var totalSynced = 0
        var totalConflicts = 0
        try {
          for (tripId in tripIds) {
            val resp = withContext(Dispatchers.IO) {
              withFreshToken { baseUrl, token ->
                scanEngine.syncPendingScans(baseUrl, token, tripId)
              }
            }
            totalSynced += resp.syncedCount
            totalConflicts += resp.conflictCount
          }

          val activeTripId = _uiState.value.activeManifest?.trip?.id
          val refreshed = activeTripId?.let { withContext(Dispatchers.IO) { store.getManifest(it) } }
          val remaining = activeTripId?.let { withContext(Dispatchers.IO) { store.getUnsyncedScanCount(it) } } ?: 0
          val totalPending = withContext(Dispatchers.IO) { store.getTotalUnsyncedScanCount() }

          val banner = if (totalSynced > 0) {
            buildString {
              append("Auto-synced $totalSynced offline scan(s).")
              if (totalConflicts > 0) {
                append(" $totalConflicts duplicate conflict(s) flagged.")
              }
            }
          } else {
            _uiState.value.infoBanner
          }

          _uiState.update {
            it.copy(
              isSyncing = false,
              isOfflineMode = false,
              activeManifest = refreshed ?: it.activeManifest,
              pendingOfflineScanCount = remaining,
              totalPendingOfflineScans = totalPending,
              infoBanner = banner,
            )
          }
        } catch (e: ApiHttpException) {
          if (e.statusCode == 401 || e.statusCode == 403) {
            handleSessionRevoked(e.message)
          } else {
            _uiState.update { it.copy(isSyncing = false) }
          }
        } catch (_: IOException) {
          _uiState.update { it.copy(isSyncing = false) }
        }
      }
    }
  }

  fun syncPendingScansNow() {
    val tripId = _uiState.value.activeManifest?.trip?.id ?: return
    if (sessionStore.getAccessToken().isNullOrBlank()) return
    if (_uiState.value.isSyncing) return

    viewModelScope.launch {
      syncMutex.withLock {
        _uiState.update { it.copy(isSyncing = true, errorMessage = null) }
        try {
          val syncResp = withContext(Dispatchers.IO) {
            withFreshToken { baseUrl, token ->
              scanEngine.syncPendingScans(baseUrl, token, tripId)
            }
          }
          val refreshed = withContext(Dispatchers.IO) { store.getManifest(tripId) }
          val (remaining, totalPending) = withContext(Dispatchers.IO) {
            store.getUnsyncedScanCount(tripId) to store.getTotalUnsyncedScanCount()
          }

          val banner = buildString {
            append("Synced ${syncResp.syncedCount} offline scan(s).")
            if (syncResp.conflictCount > 0) {
              append(" ${syncResp.conflictCount} duplicate boarding conflict(s) flagged.")
            }
          }
          _uiState.update {
            it.copy(
              isSyncing = false,
              isOfflineMode = false,
              activeManifest = refreshed ?: it.activeManifest,
              pendingOfflineScanCount = remaining,
              totalPendingOfflineScans = totalPending,
              infoBanner = banner,
            )
          }
        } catch (e: ApiHttpException) {
          if (e.statusCode == 401 || e.statusCode == 403) {
            handleSessionRevoked(e.message)
          } else {
            _uiState.update { it.copy(isSyncing = false, errorMessage = e.message) }
          }
        } catch (_: IOException) {
          _uiState.update {
            it.copy(
              isSyncing = false,
              isOfflineMode = true,
              errorMessage = "Still offline. Scans remain safely queued on this phone.",
            )
          }
        }
      }
    }
  }

  fun refreshActiveManifest() {
    val tripId = _uiState.value.activeManifest?.trip?.id ?: return
    openTrip(tripId)
  }

  private fun handleSessionRevoked(message: String) {
    sessionStore.clearSession()
    _uiState.value = ConductorUiState(
      screen = AppScreen.LOGIN,
      baseUrl = sessionStore.getBaseUrl(),
      errorMessage = message.ifBlank { "Access revoked. Please sign in again." },
    )
  }

  class Factory(
    private val api: FambaConductorApi,
    private val store: ConductorLocalStore,
    private val sessionStore: ConductorSessionStore,
    private val scanEngine: ScanEngine,
  ) : ViewModelProvider.Factory {
    @Suppress("UNCHECKED_CAST")
    override fun <T : ViewModel> create(modelClass: Class<T>): T {
      return ConductorViewModel(api, store, sessionStore, scanEngine) as T
    }
  }
}
