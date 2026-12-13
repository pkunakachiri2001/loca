package zw.famba.conductor

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.viewmodel.compose.viewModel
import zw.famba.conductor.data.ConductorSessionStore
import zw.famba.conductor.data.OkHttpFambaApiClient
import zw.famba.conductor.data.SqliteConductorStore
import zw.famba.conductor.domain.ScanEngine
import zw.famba.conductor.ui.AppScreen
import zw.famba.conductor.ui.ConductorViewModel
import zw.famba.conductor.ui.FeedbackHelper
import zw.famba.conductor.ui.LoginScreen
import zw.famba.conductor.ui.ScannerHubScreen
import zw.famba.conductor.ui.TripsScreen
import zw.famba.conductor.ui.theme.FambaConductorTheme

class MainActivity : ComponentActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge()

    val store = SqliteConductorStore(applicationContext)
    val sessionStore = ConductorSessionStore(applicationContext)
    val apiClient = OkHttpFambaApiClient()
    val scanEngine = ScanEngine(api = apiClient, store = store)
    val factory = ConductorViewModel.Factory(
      api = apiClient,
      store = store,
      sessionStore = sessionStore,
      scanEngine = scanEngine,
    )

    setContent {
      FambaConductorTheme {
        val vm: ConductorViewModel = viewModel(factory = factory)
        val state by vm.uiState.collectAsState()
        val context = LocalContext.current

        when (state.screen) {
          AppScreen.LOGIN -> LoginScreen(
            state = state,
            onLogin = { email, password, url -> vm.login(email, password, url) },
          )
          AppScreen.TRIPS -> TripsScreen(
            state = state,
            onRefresh = { vm.refreshTrips() },
            onOpenTrip = { tripId -> vm.openTrip(tripId) },
            onLogout = { vm.logout() },
          )
          AppScreen.SCANNER -> ScannerHubScreen(
            state = state,
            onBack = { vm.backToTrips() },
            onSelectStop = { stop -> vm.selectStop(stop) },
            onScanCode = { raw ->
              vm.submitScan(raw) { isValid ->
                FeedbackHelper.playScanFeedback(context, isValid)
              }
            },
            onDismissVerdict = { vm.dismissVerdict() },
            onSyncPending = { vm.syncPendingScansNow() },
            onRefreshManifest = { vm.refreshActiveManifest() },
            onToggleOffline = { offline -> vm.toggleOfflineMode(offline) },
          )
        }
      }
    }
  }
}
