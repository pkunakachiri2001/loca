package zw.famba.conductor

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.DisposableEffect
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

        // Automatically sync queued offline scans whenever 3G/4G/Wi-Fi connectivity returns
        DisposableEffect(context, vm) {
          val cm = context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
          val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
              if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
              ) {
                vm.onNetworkRestored()
              }
            }
          }
          runCatching { cm?.registerDefaultNetworkCallback(callback) }
          onDispose {
            runCatching { cm?.unregisterNetworkCallback(callback) }
          }
        }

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
            onClearInfoBanner = { vm.clearInfoBanner() },
            onMarkDelayed = { vm.markTripDelayed() },
            onDepartNextStop = { vm.departCurrentStopToNext() },
            onCompleteTrip = { vm.completeActiveTrip() },
            onDismissLatePrompt = { vm.dismissLateDeparturePrompt() },
            onApproveLateOrigin = {
              vm.approvePendingLateOriginScan { isValid ->
                FeedbackHelper.playScanFeedback(context, isValid)
              }
            },
            onRejectLateOrigin = { vm.rejectPendingLateOriginScan() },
          )
        }
      }
    }
  }
}
