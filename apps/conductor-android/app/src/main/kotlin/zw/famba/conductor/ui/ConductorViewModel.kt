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
import zw.famba.conductor.domain.ScanEngine
import java.io.IOException

enum class AppScreen {
  LOGIN,
  TRIPS,
  SCANNER,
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
  val activeManifest: CachedTripManifest? = null,
  val selectedStopName: String = "",
  val pendingOfflineScanCount: Int = 0,
  val lastVerdict: ScanVerdictDto? = null,
  val isScanning: Boolean = false,
  val isSyncing: Boolean = false,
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
      )
      refreshTrips()
    } else {
      _uiState.value = ConductorUiState(
        screen = AppScreen.LOGIN,
        baseUrl = savedBaseUrl,
      )
    }
  }

  /**
   * Executes an authenticated API operation and silently refreshes the access token on HTTP 401
   * using the persisted 7-day refresh token, so long offline highway legs never kick a conductor out.
   */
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
          // Another coroutine already refreshed the rotating token while we waited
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
        withContext(Dispatchers.IO) { store.saveTripSummaries(trips) }
        _uiState.update {
          it.copy(
            trips = trips,
            isLoading = false,
            isOfflineMode = false,
            errorMessage = null,
          )
        }
        // Silently pre-cache manifests for upcoming assigned trips (outbound + return legs)
        // so the conductor is offline-ready before leaving the terminal.
        preloadUpcomingManifests(trips)
        // Also flush any queued offline scans across trips now that we have connectivity.
        onNetworkRestored()
      } catch (e: ApiHttpException) {
        if (e.statusCode == 401 || e.statusCode == 403) {
          handleSessionRevoked(e.message)
        } else {
          _uiState.update { it.copy(isLoading = false, errorMessage = e.message) }
        }
      } catch (_: IOException) {
        val cached = withContext(Dispatchers.IO) { store.getTripSummaries() }
        _uiState.update {
          it.copy(
            trips = cached,
            isLoading = false,
            isOfflineMode = true,
            infoBanner = "Offline mode — showing saved trips.",
          )
        }
      }
    }
  }

  private fun preloadUpcomingManifests(trips: List<ConductorTripSummaryDto>) {
    val candidates = trips
      .filter { it.status == "SCHEDULED" || it.status == "BOARDING" }
      .take(4)
    if (candidates.isEmpty()) return

    viewModelScope.launch(Dispatchers.IO) {
      for (trip in candidates) {
        runCatching {
          val manifestResp = withFreshToken { baseUrl, token ->
            api.fetchTripManifest(baseUrl, token, trip.id)
          }
          store.saveManifest(manifestResp)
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
        val pendingCount = withContext(Dispatchers.IO) { store.getUnsyncedScanCount(tripId) }
        val defaultStop = cached?.trip?.stops?.firstOrNull()?.stopName.orEmpty()

        _uiState.update {
          it.copy(
            screen = AppScreen.SCANNER,
            activeManifest = cached,
            selectedStopName = defaultStop,
            pendingOfflineScanCount = pendingCount,
            isLoading = false,
            isOfflineMode = false,
            infoBanner = "Manifest synced — ready for online & offline boarding.",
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
          val defaultStop = cached.trip.stops.firstOrNull()?.stopName.orEmpty()
          _uiState.update {
            it.copy(
              screen = AppScreen.SCANNER,
              activeManifest = cached,
              selectedStopName = defaultStop,
              pendingOfflineScanCount = pendingCount,
              isLoading = false,
              isOfflineMode = true,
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
        errorMessage = null,
      )
    }
    refreshTrips()
  }

  fun selectStop(stopName: String) {
    _uiState.update { it.copy(selectedStopName = stopName) }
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

  fun submitScan(rawInput: String, onVerdictFeedback: (Boolean) -> Unit) {
    val state = _uiState.value
    val tripId = state.activeManifest?.trip?.id ?: return
    if (sessionStore.getAccessToken().isNullOrBlank()) return
    if (state.isScanning) return

    viewModelScope.launch {
      _uiState.update { it.copy(isScanning = true, errorMessage = null) }
      try {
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
            )
          }
        }
        val refreshedManifest = withContext(Dispatchers.IO) { store.getManifest(tripId) }
        val pendingCount = withContext(Dispatchers.IO) { store.getUnsyncedScanCount(tripId) }

        onVerdictFeedback(verdict.valid)
        _uiState.update {
          it.copy(
            isScanning = false,
            lastVerdict = verdict,
            activeManifest = refreshedManifest ?: it.activeManifest,
            pendingOfflineScanCount = pendingCount,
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
                result = "CANCELLED",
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

  /**
   * Called automatically by Android ConnectivityManager whenever 3G/4G/Wi-Fi returns.
   * Silently flushes all queued offline scans across every trip without conductor intervention.
   */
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
          val remaining = withContext(Dispatchers.IO) { store.getUnsyncedScanCount(tripId) }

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
