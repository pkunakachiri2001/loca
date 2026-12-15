package zw.famba.conductor.ui

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Place
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import kotlinx.coroutines.delay
import zw.famba.conductor.data.BusStopDto
import zw.famba.conductor.data.ManifestTicketDto
import zw.famba.conductor.data.ScanVerdictDto
import zw.famba.conductor.data.StopSummaryDto
import zw.famba.conductor.ui.theme.FambaAmber
import zw.famba.conductor.ui.theme.FambaAmberLight
import zw.famba.conductor.ui.theme.FambaBorder
import zw.famba.conductor.ui.theme.FambaCrimson
import zw.famba.conductor.ui.theme.FambaCrimsonLight
import zw.famba.conductor.ui.theme.FambaEmerald
import zw.famba.conductor.ui.theme.FambaEmeraldBright
import zw.famba.conductor.ui.theme.FambaEmeraldLight
import zw.famba.conductor.ui.theme.FambaSlateDark
import zw.famba.conductor.ui.theme.FambaSlateMid
import zw.famba.conductor.ui.theme.FambaSlateMuted
import zw.famba.conductor.ui.theme.FambaSurface

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ScannerHubScreen(
  state: ConductorUiState,
  onBack: () -> Unit,
  onSelectStop: (String) -> Unit,
  onScanCode: (String) -> Unit,
  onDismissVerdict: () -> Unit,
  onSyncPending: () -> Unit,
  onRefreshManifest: () -> Unit,
  onToggleOffline: (Boolean) -> Unit,
  onClearInfoBanner: () -> Unit,
  onMarkDelayed: () -> Unit,
  onDepartNextStop: () -> Unit,
  onCompleteTrip: () -> Unit,
  onDismissLatePrompt: () -> Unit,
  onApproveLateOrigin: () -> Unit,
  onRejectLateOrigin: () -> Unit,
) {
  val manifest = state.activeManifest
  var activeTab by remember { mutableIntStateOf(0) } // 0 = Scan, 1 = Passengers, 2 = Stops
  var showEndTripConfirm by remember { mutableStateOf(false) }

  // Native Android Back-button navigation hierarchy:
  // 1) Verdict open -> dismiss verdict back to live camera
  // 2) Passengers/Stops tab -> switch back to Scan tab
  // 3) Scan tab -> return to Today's Departures list
  BackHandler(enabled = true) {
    when {
      state.lastVerdict != null -> onDismissVerdict()
      activeTab != 0 -> activeTab = 0
      else -> onBack()
    }
  }

  // Auto-fade transient status notices after 3.5s
  LaunchedEffect(state.infoBanner) {
    if (!state.infoBanner.isNullOrBlank()) {
      delay(3500)
      onClearInfoBanner()
    }
  }

  val boardedCount = manifest?.tickets?.count { it.status == "BOARDED" || it.status == "ALIGHTED" } ?: 0
  val totalPaid = manifest?.tickets?.size ?: 0
  val endpoints = remember(manifest?.trip) {
    extractRouteEndpoints(manifest?.trip?.routeName, manifest?.trip?.stops.orEmpty())
  }
  val tripTimeLabel = remember(manifest?.trip?.departureTime) {
    formatHarareTime(manifest?.trip?.departureTime)
  }
  val tripDayLabel = remember(manifest?.trip?.serviceDate) {
    formatShortDayPrefix(parseServiceDate(manifest?.trip?.serviceDate))
  }

  Scaffold(
    containerColor = FambaSurface,
    topBar = {
      TopAppBar(
        colors = TopAppBarDefaults.topAppBarColors(
          containerColor = FambaSlateDark,
          titleContentColor = Color.White,
          navigationIconContentColor = Color.White,
          actionIconContentColor = Color.White,
        ),
        navigationIcon = {
          IconButton(
            onClick = {
              if (state.lastVerdict != null) {
                onDismissVerdict()
              } else {
                onBack()
              }
            },
          ) {
            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back to trips")
          }
        },
        title = {
          Column {
            Row(verticalAlignment = Alignment.CenterVertically) {
              Text(
                text = endpoints.origin,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                color = Color.White,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
              if (endpoints.destination.isNotBlank()) {
                Icon(
                  imageVector = Icons.AutoMirrored.Filled.ArrowForward,
                  contentDescription = "to",
                  tint = FambaEmeraldLight,
                  modifier = Modifier
                    .padding(horizontal = 5.dp)
                    .size(15.dp),
                )
                Text(
                  text = endpoints.destination,
                  style = MaterialTheme.typography.titleMedium,
                  fontWeight = FontWeight.Bold,
                  color = Color.White,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }
            }
            Text(
              text = buildString {
                if (tripDayLabel.isNotBlank()) {
                  append("$tripDayLabel • ")
                }
                append("$tripTimeLabel CAT • $boardedCount/$totalPaid boarded")
              },
              style = MaterialTheme.typography.bodySmall,
              color = Color.White.copy(alpha = 0.76f),
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
        },
        actions = {
          if (state.pendingOfflineScanCount > 0) {
            Box(
              modifier = Modifier
                .clip(RoundedCornerShape(999.dp))
                .background(FambaAmber)
                .clickable(enabled = !state.isSyncing, onClick = onSyncPending)
                .padding(horizontal = 9.dp, vertical = 5.dp),
            ) {
              Row(verticalAlignment = Alignment.CenterVertically) {
                if (state.isSyncing) {
                  CircularProgressIndicator(
                    color = Color.White,
                    strokeWidth = 2.dp,
                    modifier = Modifier.size(13.dp),
                  )
                } else {
                  Icon(
                    Icons.AutoMirrored.Filled.Send,
                    contentDescription = "Sync offline scans",
                    tint = Color.White,
                    modifier = Modifier.size(14.dp),
                  )
                }
                Spacer(modifier = Modifier.width(4.dp))
                Text(
                  text = "${state.pendingOfflineScanCount}",
                  style = MaterialTheme.typography.labelMedium,
                  color = Color.White,
                )
              }
            }
            Spacer(modifier = Modifier.width(6.dp))
          }

          // Compact Online / Offline indicator dot pill inside the navy header
          Row(
            modifier = Modifier
              .clip(RoundedCornerShape(999.dp))
              .background(Color.White.copy(alpha = 0.12f))
              .clickable { onToggleOffline(!state.isOfflineMode) }
              .padding(horizontal = 9.dp, vertical = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Box(
              modifier = Modifier
                .size(7.dp)
                .clip(CircleShape)
                .background(if (state.isOfflineMode) FambaAmber else FambaEmeraldBright),
            )
            Spacer(modifier = Modifier.width(5.dp))
            Text(
              text = if (state.isOfflineMode) "Offline" else "Online",
              style = MaterialTheme.typography.labelSmall,
              color = Color.White,
              maxLines = 1,
              softWrap = false,
            )
          }

          IconButton(onClick = onRefreshManifest, enabled = !state.isLoading) {
            Icon(Icons.Default.Refresh, contentDescription = "Refresh manifest")
          }
        },
      )
    },
    bottomBar = {
      NavigationBar(
        containerColor = Color.White,
        tonalElevation = 4.dp,
      ) {
        val navColors = NavigationBarItemDefaults.colors(
          selectedIconColor = FambaEmerald,
          selectedTextColor = FambaEmerald,
          indicatorColor = FambaEmeraldLight,
          unselectedIconColor = FambaSlateMuted,
          unselectedTextColor = FambaSlateMuted,
        )
        NavigationBarItem(
          selected = activeTab == 0,
          onClick = { activeTab = 0 },
          icon = { Icon(Icons.Default.CheckCircle, contentDescription = null) },
          label = { Text("Scan", style = MaterialTheme.typography.labelMedium, maxLines = 1) },
          colors = navColors,
        )
        NavigationBarItem(
          selected = activeTab == 1,
          onClick = { activeTab = 1 },
          icon = { Icon(Icons.Default.Person, contentDescription = null) },
          label = { Text("Passengers", style = MaterialTheme.typography.labelMedium, maxLines = 1) },
          colors = navColors,
        )
        NavigationBarItem(
          selected = activeTab == 2,
          onClick = { activeTab = 2 },
          icon = { Icon(Icons.Default.Place, contentDescription = null) },
          label = { Text("Stops", style = MaterialTheme.typography.labelMedium, maxLines = 1) },
          colors = navColors,
        )
      }
    },
  ) { innerPadding ->
    Box(
      modifier = Modifier
        .fillMaxSize()
        .padding(innerPadding),
    ) {
      Column(modifier = Modifier.fillMaxSize()) {
        if (!state.infoBanner.isNullOrBlank()) {
          Box(
            modifier = Modifier
              .fillMaxWidth()
              .background(FambaEmeraldLight)
              .padding(horizontal = 14.dp, vertical = 6.dp),
          ) {
            Text(
              text = state.infoBanner,
              style = MaterialTheme.typography.bodySmall,
              color = FambaEmerald,
              fontWeight = FontWeight.SemiBold,
            )
          }
        }

        if (!state.errorMessage.isNullOrBlank()) {
          Box(
            modifier = Modifier
              .fillMaxWidth()
              .background(FambaCrimsonLight)
              .padding(horizontal = 14.dp, vertical = 6.dp),
          ) {
            Text(
              text = state.errorMessage,
              style = MaterialTheme.typography.bodySmall,
              color = FambaCrimson,
              fontWeight = FontWeight.SemiBold,
            )
          }
        }

        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
          when (activeTab) {
            0 -> ScanTabContent(
              state = state,
              stops = manifest?.trip?.stops.orEmpty(),
              onSelectStop = onSelectStop,
              onScanCode = onScanCode,
              onDepartNextStop = onDepartNextStop,
              onRequestEndTrip = { showEndTripConfirm = true },
            )
            1 -> PassengersTabContent(
              tickets = manifest?.tickets.orEmpty(),
              isBoardingLocked = state.timingStatus != TripTimingStatus.OPEN,
              onManualBoard = { ticket -> onScanCode(ticket.ticketCode) },
            )
            2 -> StopsTabContent(
              stops = manifest?.stopSummaries.orEmpty(),
            )
          }
        }
      }

      // Full-Bleed Edge-to-Edge Gate Verdict Screen (Green Valid / Red Rejected / Amber Late-Origin)
      val verdict = state.lastVerdict
      if (verdict != null) {
        FullScreenGateVerdict(
          verdict = verdict,
          currentRouteEndpoints = endpoints,
          onDismiss = onDismissVerdict,
          onApproveLateOrigin = onApproveLateOrigin,
          onRejectLateOrigin = onRejectLateOrigin,
        )
      }
    }
  }

  // DEC-27 One-Time Late Departure Prompt (>60m past scheduled stop departure)
  if (state.showLateDeparturePrompt) {
    val sortedStops = manifest?.trip?.stops.orEmpty().sortedBy { it.stopOrder }
    val currentClean = parseStopLabel(state.selectedStopName).city
    val currentIdx = sortedStops.indexOfFirst {
      parseStopLabel(it.displayName).city.equals(currentClean, ignoreCase = true)
    }.coerceAtLeast(0)
    val nextStopLabel = if (currentIdx < sortedStops.lastIndex) {
      parseStopLabel(sortedStops[currentIdx + 1].displayName).city
    } else {
      null
    }
    val hrs = state.lateMinutesOverdue / 60
    val mins = state.lateMinutesOverdue % 60
    val overdueText = if (hrs > 0) "${hrs}h ${mins}m" else "${mins}m"

    androidx.compose.material3.AlertDialog(
      onDismissRequest = onDismissLatePrompt,
      title = {
        Text(
          text = "Past Scheduled Departure",
          style = MaterialTheme.typography.titleLarge,
          color = FambaSlateDark,
        )
      },
      text = {
        Text(
          text = "This trip is $overdueText past the scheduled departure from ${currentClean.ifBlank { "this stop" }}. What is the bus status?",
          style = MaterialTheme.typography.bodyMedium,
          color = FambaSlateMid,
        )
      },
      confirmButton = {
        Column(
          modifier = Modifier.fillMaxWidth(),
          verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Button(
            onClick = onMarkDelayed,
            colors = ButtonDefaults.buttonColors(containerColor = FambaAmber),
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth(),
          ) {
            Text("Bus is Delayed — Keep Scanning", fontWeight = FontWeight.Bold)
          }
          if (!nextStopLabel.isNullOrBlank()) {
            Button(
              onClick = onDepartNextStop,
              colors = ButtonDefaults.buttonColors(containerColor = FambaEmerald),
              shape = RoundedCornerShape(12.dp),
              modifier = Modifier.fillMaxWidth(),
            ) {
              Text("Departed — Move to $nextStopLabel", fontWeight = FontWeight.Bold)
            }
          }
          androidx.compose.material3.OutlinedButton(
            onClick = {
              onDismissLatePrompt()
              showEndTripConfirm = true
            },
            shape = RoundedCornerShape(12.dp),
            border = BorderStroke(1.dp, FambaCrimson),
            modifier = Modifier.fillMaxWidth(),
          ) {
            Text("End / Complete Trip", color = FambaCrimson, fontWeight = FontWeight.Bold)
          }
        }
      },
    )
  }

  // End Trip Confirmation Dialog
  if (showEndTripConfirm) {
    val unboarded = (totalPaid - boardedCount).coerceAtLeast(0)
    androidx.compose.material3.AlertDialog(
      onDismissRequest = { showEndTripConfirm = false },
      title = {
        Text(
          text = "Complete This Trip?",
          style = MaterialTheme.typography.titleLarge,
          color = FambaSlateDark,
        )
      },
      text = {
        Text(
          text = "Final count: $boardedCount of $totalPaid passengers boarded ($unboarded no-show). Completing closes scanning permanently for this departure.",
          style = MaterialTheme.typography.bodyMedium,
          color = FambaSlateMid,
        )
      },
      confirmButton = {
        Button(
          onClick = {
            showEndTripConfirm = false
            onCompleteTrip()
          },
          colors = ButtonDefaults.buttonColors(containerColor = FambaCrimson),
        ) {
          Text("End Trip & Close Scanning")
        }
      },
      dismissButton = {
        androidx.compose.material3.TextButton(onClick = { showEndTripConfirm = false }) {
          Text("Cancel", color = FambaSlateMuted)
        }
      },
    )
  }
}

@Composable
private fun ScanTabContent(
  state: ConductorUiState,
  stops: List<BusStopDto>,
  onSelectStop: (String) -> Unit,
  onScanCode: (String) -> Unit,
  onDepartNextStop: () -> Unit,
  onRequestEndTrip: () -> Unit,
) {
  // DEC-27 Hard Lock Screen when >2h before departure OR trip completed / >4h past arrival
  if (state.timingStatus != TripTimingStatus.OPEN) {
    val isEarly = state.timingStatus == TripTimingStatus.TOO_EARLY
    Box(
      modifier = Modifier
        .fillMaxSize()
        .background(FambaSlateDark)
        .padding(28.dp),
      contentAlignment = Alignment.Center,
    ) {
      Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        Box(
          modifier = Modifier
            .size(72.dp)
            .clip(CircleShape)
            .background(if (isEarly) FambaAmber else FambaCrimson),
          contentAlignment = Alignment.Center,
        ) {
          Icon(
            imageVector = if (isEarly) Icons.Default.Place else Icons.Default.Clear,
            contentDescription = null,
            tint = Color.White,
            modifier = Modifier.size(38.dp),
          )
        }
        Text(
          text = if (isEarly) "Boarding Not Open Yet" else "Boarding Closed",
          style = MaterialTheme.typography.headlineMedium,
          color = Color.White,
          textAlign = TextAlign.Center,
        )
        Text(
          text = state.timingLockMessage ?: "Scanning is currently closed for this departure.",
          style = MaterialTheme.typography.bodyLarge,
          color = Color.White.copy(alpha = 0.82f),
          textAlign = TextAlign.Center,
        )
        Text(
          text = "You can still inspect the Passengers and Stops tabs below.",
          style = MaterialTheme.typography.bodySmall,
          color = Color.White.copy(alpha = 0.60f),
          textAlign = TextAlign.Center,
        )
      }
    }
    return
  }

  val context = LocalContext.current
  var hasCameraPermission by remember {
    mutableStateOf(
      ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED,
    )
  }
  val permissionLauncher = rememberLauncherForActivityResult(
    contract = ActivityResultContracts.RequestPermission(),
  ) { granted ->
    hasCameraPermission = granted
  }

  var manualCode by remember { mutableStateOf("") }
  val sortedStops = remember(stops) { stops.sortedBy { it.stopOrder } }
  val currentClean = parseStopLabel(state.selectedStopName).city
  val currentIdx = sortedStops.indexOfFirst {
    parseStopLabel(it.displayName).city.equals(currentClean, ignoreCase = true)
  }.coerceAtLeast(0)
  val isAtFinalStop = sortedStops.isNotEmpty() && currentIdx >= sortedStops.lastIndex
  val nextStopCity = if (sortedStops.isNotEmpty() && currentIdx < sortedStops.lastIndex) {
    parseStopLabel(sortedStops[currentIdx + 1].displayName).city
  } else {
    null
  }

  Column(modifier = Modifier.fillMaxSize()) {
    // Full-Bleed Edge-to-Edge Camera with Floating Stop Selector & Depart/End Trip Action
    if (hasCameraPermission) {
      CameraQrScannerView(
        isPaused = state.lastVerdict != null || state.isScanning || state.showLateDeparturePrompt,
        onQrScanned = onScanCode,
        modifier = Modifier
          .fillMaxWidth()
          .weight(1f),
        topOverlay = {
          if (sortedStops.isNotEmpty()) {
            Row(
              modifier = Modifier
                .align(Alignment.TopCenter)
                .fillMaxWidth()
                .background(Color.Black.copy(alpha = 0.42f))
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 12.dp, vertical = 10.dp),
              horizontalArrangement = Arrangement.spacedBy(8.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              for (stop in sortedStops) {
                val cityLabel = parseStopLabel(stop.displayName).city.ifBlank { stop.displayName }
                val selected = state.selectedStopName == stop.displayName || state.selectedStopName == cityLabel
                Surface(
                  onClick = { onSelectStop(cityLabel) },
                  shape = RoundedCornerShape(999.dp),
                  color = if (selected) FambaEmerald else Color.White.copy(alpha = 0.92f),
                  shadowElevation = 2.dp,
                ) {
                  Text(
                    text = cityLabel,
                    style = MaterialTheme.typography.labelMedium,
                    color = if (selected) Color.White else FambaSlateDark,
                    maxLines = 1,
                    softWrap = false,
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp),
                  )
                }
              }

              // 1-Tap Stop Progression or End Trip pill right at the end of the stop bar
              Surface(
                onClick = { if (isAtFinalStop) onRequestEndTrip() else onDepartNextStop() },
                shape = RoundedCornerShape(999.dp),
                color = if (isAtFinalStop) FambaCrimson else FambaSlateDark,
                border = BorderStroke(1.dp, Color.White.copy(alpha = 0.35f)),
              ) {
                Text(
                  text = if (isAtFinalStop) "End Trip" else "Next: $nextStopCity",
                  style = MaterialTheme.typography.labelMedium,
                  color = Color.White,
                  maxLines = 1,
                  softWrap = false,
                  modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                )
              }
            }
          }
        },
      )
    } else {
      Box(
        modifier = Modifier
          .fillMaxWidth()
          .weight(1f)
          .background(FambaSlateDark)
          .padding(24.dp),
        contentAlignment = Alignment.Center,
      ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
          Box(
            modifier = Modifier
              .size(64.dp)
              .clip(CircleShape)
              .background(FambaEmerald),
            contentAlignment = Alignment.Center,
          ) {
            Icon(
              imageVector = Icons.Default.CheckCircle,
              contentDescription = null,
              tint = Color.White,
              modifier = Modifier.size(34.dp),
            )
          }
          Spacer(modifier = Modifier.height(14.dp))
          Text(
            text = "Camera Access Needed",
            style = MaterialTheme.typography.headlineSmall,
            color = Color.White,
          )
          Spacer(modifier = Modifier.height(6.dp))
          Text(
            text = "Allow camera permission to scan passenger QR tickets.",
            style = MaterialTheme.typography.bodyMedium,
            color = Color.White.copy(alpha = 0.78f),
            textAlign = TextAlign.Center,
          )
          Spacer(modifier = Modifier.height(18.dp))
          Button(
            onClick = { permissionLauncher.launch(Manifest.permission.CAMERA) },
            colors = ButtonDefaults.buttonColors(containerColor = FambaEmerald),
            shape = RoundedCornerShape(12.dp),
          ) {
            Text("Enable Camera Scanner", style = MaterialTheme.typography.labelLarge)
          }
        }
      }
    }

    // Sleek Docked White Bottom Manual Code Bar
    Surface(
      modifier = Modifier.fillMaxWidth(),
      color = Color.White,
      shadowElevation = 6.dp,
    ) {
      Column {
        HorizontalDivider(color = FambaBorder)
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 10.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          OutlinedTextField(
            value = manualCode,
            onValueChange = { manualCode = it.uppercase() },
            placeholder = {
              Text(
                text = "Enter ticket code FMB-...",
                style = MaterialTheme.typography.bodyMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            },
            singleLine = true,
            shape = RoundedCornerShape(12.dp),
            colors = OutlinedTextFieldDefaults.colors(
              focusedBorderColor = FambaEmerald,
              unfocusedBorderColor = FambaBorder,
            ),
            modifier = Modifier.weight(1f),
          )
          Button(
            onClick = {
              if (manualCode.isNotBlank()) {
                onScanCode(manualCode.trim())
                manualCode = ""
              }
            },
            enabled = manualCode.isNotBlank() && !state.isScanning,
            colors = ButtonDefaults.buttonColors(containerColor = FambaEmerald),
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.height(52.dp),
          ) {
            Text("Verify", style = MaterialTheme.typography.labelLarge)
          }
        }
      }
    }
  }
}

/**
 * Full-Screen Edge-to-Edge Gate Verdict Screen (Screen 3 of approved mockup).
 * - Fills the entire scanner canvas in solid Emerald (valid) or Crimson (rejected).
 * - Uses vertical stacked Board / Drop-off timeline so long stop names never crush.
 * - Pins the "Scan Next Passenger" button at the bottom so it can never clip off-screen.
 * - Never auto-dismisses; conductor confirms explicitly or presses Back.
 */
@Composable
private fun FullScreenGateVerdict(
  verdict: ScanVerdictDto,
  currentRouteEndpoints: RouteEndpoints,
  onDismiss: () -> Unit,
  onApproveLateOrigin: () -> Unit,
  onRejectLateOrigin: () -> Unit,
) {
  val isAmberLateOrigin = verdict.requiresLateOriginConfirmation || verdict.result == "LATE_ORIGIN_CONFIRM"
  val ticket = verdict.ticket
  val expectedSchedule = remember(verdict) {
    if (verdict.result == "WRONG_TRIP" && ticket != null) {
      formatExpectedSchedule(
        departureIso = ticket.expectedDepartureTime,
        serviceDate = ticket.expectedServiceDate,
        tripCode = ticket.expectedTripCode ?: verdict.message,
      )
    } else {
      null
    }
  }

  val isWrongDateSameBus = remember(verdict, currentRouteEndpoints) {
    if (verdict.result != "WRONG_TRIP" || ticket == null) return@remember false
    val tOrigin = parseStopLabel(ticket.originStopName).city
    val tDest = parseStopLabel(ticket.destinationStopName).city
    val expectedRoute = sanitizeDisplayText(ticket.expectedRouteName)
    val currentRouteClean = "${currentRouteEndpoints.origin} to ${currentRouteEndpoints.destination}".trim()
    (expectedRoute.isNotBlank() && expectedRoute.equals(currentRouteClean, ignoreCase = true)) ||
      (tOrigin.isNotBlank() && tDest.isNotBlank() &&
        tOrigin.equals(currentRouteEndpoints.origin, ignoreCase = true) &&
        tDest.equals(currentRouteEndpoints.destination, ignoreCase = true))
  }

  val isDifferentBus = remember(verdict, currentRouteEndpoints, isWrongDateSameBus) {
    verdict.result == "WRONG_TRIP" && ticket != null && !isWrongDateSameBus &&
      (ticket.originStopName.isNotBlank() || !ticket.expectedRouteName.isNullOrBlank())
  }

  val bg = when {
    isAmberLateOrigin -> FambaAmber
    verdict.valid -> FambaEmerald
    else -> FambaCrimson
  }
  val badgeText = when {
    isAmberLateOrigin -> "LATE ORIGIN BOARDING"
    verdict.valid && verdict.wasOfflineVerified -> "BOARDED (OFFLINE)"
    verdict.valid -> "VALID — ADMIT PASSENGER"
    verdict.result == "ALREADY_BOARDED" -> "ALREADY SCANNED"
    verdict.result == "WRONG_TRIP" && isWrongDateSameBus -> "WRONG DATE"
    verdict.result == "WRONG_TRIP" && isDifferentBus -> "WRONG BUS"
    verdict.result == "WRONG_TRIP" -> "WRONG BUS / DATE"
    verdict.result == "TOO_EARLY" -> "TOO EARLY TO BOARD"
    verdict.result == "TRIP_CLOSED" -> "BOARDING CLOSED"
    verdict.result == "CANCELLED" -> "TICKET CANCELLED"
    verdict.result == "UNPAID_OR_EXPIRED" -> "UNPAID TICKET"
    else -> "TICKET REJECTED"
  }

  val subtitleText = remember(verdict, expectedSchedule, isWrongDateSameBus, isDifferentBus) {
    when {
      verdict.result == "ALREADY_BOARDED" && ticket != null && !ticket.boardedAt.isNullOrBlank() -> {
        val stopClean = parseStopLabel(ticket.boardedStopName ?: ticket.originStopName).city.ifBlank { "departure" }
        "Boarded at $stopClean • ${formatHarareTime(ticket.boardedAt)} CAT"
      }
      verdict.result == "WRONG_TRIP" -> {
        when {
          isWrongDateSameBus -> "Same route, but booked for a different day."
          isDifferentBus -> "This pass belongs to another coach."
          else -> "This ticket is not valid for this departure."
        }
      }
      else -> sanitizeDisplayText(verdict.message)
    }
  }

  Column(
    modifier = Modifier
      .fillMaxSize()
      .background(bg)
      .padding(horizontal = 20.dp, vertical = 18.dp),
    verticalArrangement = Arrangement.SpaceBetween,
  ) {
    Column(
      modifier = Modifier
        .weight(1f)
        .fillMaxWidth()
        .verticalScroll(rememberScrollState()),
      horizontalAlignment = Alignment.CenterHorizontally,
      verticalArrangement = Arrangement.Center,
    ) {
      Spacer(modifier = Modifier.height(8.dp))

      // Crisp White Circle Status Icon
      Box(
        modifier = Modifier
          .size(76.dp)
          .clip(CircleShape)
          .background(Color.White),
        contentAlignment = Alignment.Center,
      ) {
        Icon(
          imageVector = when {
            isAmberLateOrigin -> Icons.Default.Warning
            verdict.valid -> Icons.Default.Check
            else -> Icons.Default.Clear
          },
          contentDescription = null,
          tint = bg,
          modifier = Modifier.size(46.dp),
        )
      }

      Spacer(modifier = Modifier.height(16.dp))

      Text(
        text = badgeText,
        style = MaterialTheme.typography.headlineMedium,
        fontWeight = FontWeight.ExtraBold,
        color = Color.White,
        textAlign = TextAlign.Center,
      )

      Spacer(modifier = Modifier.height(6.dp))

      Text(
        text = subtitleText,
        style = MaterialTheme.typography.bodyLarge,
        color = Color.White.copy(alpha = 0.92f),
        textAlign = TextAlign.Center,
      )

      if (ticket != null) {
        Spacer(modifier = Modifier.height(22.dp))

        // Translucent White Boarding-Pass Detail Card with Vertical Stacked Route Timeline
        Surface(
          modifier = Modifier.fillMaxWidth(),
          shape = RoundedCornerShape(18.dp),
          color = Color.White.copy(alpha = 0.16f),
          border = BorderStroke(1.dp, Color.White.copy(alpha = 0.25f)),
        ) {
          Column(
            modifier = Modifier.padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
          ) {
            // Row 1: Passenger Name + Ticket Code Badge
            Row(
              modifier = Modifier.fillMaxWidth(),
              horizontalArrangement = Arrangement.SpaceBetween,
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Text(
                text = ticket.passengerName.ifBlank { "Passenger" },
                style = MaterialTheme.typography.titleLarge,
                color = Color.White,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
              )
              if (ticket.ticketCode.isNotBlank()) {
                Spacer(modifier = Modifier.width(10.dp))
                Surface(
                  shape = RoundedCornerShape(8.dp),
                  color = Color.White.copy(alpha = 0.18f),
                  border = BorderStroke(1.dp, Color.White.copy(alpha = 0.35f)),
                ) {
                  Text(
                    text = ticket.ticketCode,
                    style = MaterialTheme.typography.labelMedium,
                    color = Color.White,
                    maxLines = 1,
                    softWrap = false,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                  )
                }
              }
            }

            // Prominent Scheduled Departure highlight when passenger scanned onto wrong bus/date
            if (!expectedSchedule.isNullOrBlank()) {
              Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                color = Color.White.copy(alpha = 0.20f),
                border = BorderStroke(1.dp, Color.White.copy(alpha = 0.32f)),
              ) {
                Column(
                  modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                  verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                  Text(
                    text = "SCHEDULED FOR",
                    style = MaterialTheme.typography.labelSmall,
                    color = Color.White.copy(alpha = 0.80f),
                  )
                  Text(
                    text = expectedSchedule,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.ExtraBold,
                    color = Color.White,
                  )
                }
              }
            }

            // Row 2: Stacked Vertical Board / Drop-off Timeline (never crushes on 360dp phones!)
            if (ticket.originStopName.isNotBlank() || ticket.destinationStopName.isNotBlank()) {
              val originParsed = parseStopLabel(ticket.originStopName)
              val destParsed = parseStopLabel(ticket.destinationStopName)

              HorizontalDivider(color = Color.White.copy(alpha = 0.22f))

              Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(verticalAlignment = Alignment.Top) {
                  Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier.padding(top = 5.dp),
                  ) {
                    Box(
                      modifier = Modifier
                        .size(10.dp)
                        .clip(CircleShape)
                        .background(Color.White),
                    )
                    Box(
                      modifier = Modifier
                        .width(2.dp)
                        .height(34.dp)
                        .background(Color.White.copy(alpha = 0.55f)),
                    )
                  }
                  Spacer(modifier = Modifier.width(12.dp))
                  Column(modifier = Modifier.weight(1f)) {
                    Text(
                      text = "Board: ${originParsed.city.ifBlank { ticket.originStopName }}",
                      style = MaterialTheme.typography.titleMedium,
                      fontWeight = FontWeight.Bold,
                      color = Color.White,
                    )
                    if (!originParsed.terminal.isNullOrBlank()) {
                      Text(
                        text = originParsed.terminal,
                        style = MaterialTheme.typography.bodySmall,
                        color = Color.White.copy(alpha = 0.85f),
                      )
                    }
                  }
                }

                Row(verticalAlignment = Alignment.Top) {
                  Box(
                    modifier = Modifier
                      .padding(top = 5.dp)
                      .size(10.dp)
                      .clip(CircleShape)
                      .background(Color.White),
                  )
                  Spacer(modifier = Modifier.width(12.dp))
                  Column(modifier = Modifier.weight(1f)) {
                    Text(
                      text = "Drop-off: ${destParsed.city.ifBlank { ticket.destinationStopName }}",
                      style = MaterialTheme.typography.titleMedium,
                      fontWeight = FontWeight.Bold,
                      color = Color.White,
                    )
                    if (!destParsed.terminal.isNullOrBlank()) {
                      Text(
                        text = destParsed.terminal,
                        style = MaterialTheme.typography.bodySmall,
                        color = Color.White.copy(alpha = 0.85f),
                      )
                    }
                  }
                }
              }
            }
          }
        }
      }

      Spacer(modifier = Modifier.height(16.dp))
    }

    // Pinned Bottom Primary Button(s) — Amber Late-Origin gives explicit Admit / Reject choice
    if (isAmberLateOrigin) {
      Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Button(
          onClick = onApproveLateOrigin,
          colors = ButtonDefaults.buttonColors(
            containerColor = Color.White,
            contentColor = FambaEmerald,
          ),
          shape = RoundedCornerShape(14.dp),
          modifier = Modifier
            .fillMaxWidth()
            .height(54.dp),
        ) {
          Text(
            text = "Admit Late Passenger (Log Audit)",
            style = MaterialTheme.typography.labelLarge,
            fontSize = 15.sp,
            fontWeight = FontWeight.ExtraBold,
          )
        }
        androidx.compose.material3.OutlinedButton(
          onClick = onRejectLateOrigin,
          border = BorderStroke(1.5.dp, Color.White),
          shape = RoundedCornerShape(14.dp),
          modifier = Modifier
            .fillMaxWidth()
            .height(48.dp),
        ) {
          Text(
            text = "Reject Passenger",
            style = MaterialTheme.typography.labelLarge,
            color = Color.White,
          )
        }
      }
    } else {
      Button(
        onClick = onDismiss,
        colors = ButtonDefaults.buttonColors(
          containerColor = Color.White,
          contentColor = bg,
        ),
        shape = RoundedCornerShape(14.dp),
        modifier = Modifier
          .fillMaxWidth()
          .height(54.dp),
      ) {
        Text(
          text = "Scan Next Passenger",
          style = MaterialTheme.typography.labelLarge,
          fontSize = 16.sp,
          fontWeight = FontWeight.ExtraBold,
        )
      }
    }
  }
}

@Composable
private fun PassengersTabContent(
  tickets: List<ManifestTicketDto>,
  isBoardingLocked: Boolean,
  onManualBoard: (ManifestTicketDto) -> Unit,
) {
  var searchQuery by remember { mutableStateOf("") }
  var filterMode by remember { mutableIntStateOf(0) } // 0 = All, 1 = Waiting, 2 = Boarded

  val waitingCount = remember(tickets) { tickets.count { it.status == "PAID" } }
  val boardedCount = remember(tickets) { tickets.count { it.status == "BOARDED" || it.status == "ALIGHTED" } }

  val filtered = remember(tickets, searchQuery, filterMode) {
    val q = searchQuery.trim().lowercase()
    tickets.filter { tk ->
      val isBoarded = tk.status == "BOARDED" || tk.status == "ALIGHTED"
      val matchesStatus = when (filterMode) {
        1 -> !isBoarded
        2 -> isBoarded
        else -> true
      }
      val matchesQuery = q.isEmpty() ||
        tk.passengerName.lowercase().contains(q) ||
        tk.ticketCode.lowercase().contains(q) ||
        tk.passengerPhone.lowercase().contains(q)
      matchesStatus && matchesQuery
    }
  }

  Column(modifier = Modifier.fillMaxSize()) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 14.dp, vertical = 10.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      OutlinedTextField(
        value = searchQuery,
        onValueChange = { searchQuery = it },
        leadingIcon = { Icon(Icons.Default.Search, contentDescription = null, tint = FambaSlateMuted) },
        placeholder = { Text("Search name, phone, or code", style = MaterialTheme.typography.bodyMedium) },
        singleLine = true,
        shape = RoundedCornerShape(14.dp),
        colors = OutlinedTextFieldDefaults.colors(
          focusedContainerColor = Color.White,
          unfocusedContainerColor = Color.White,
          focusedBorderColor = FambaEmerald,
          unfocusedBorderColor = FambaBorder,
        ),
        modifier = Modifier.fillMaxWidth(),
      )

      Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        FilterChip(
          selected = filterMode == 0,
          onClick = { filterMode = 0 },
          label = { Text("All (${tickets.size})", style = MaterialTheme.typography.labelMedium, maxLines = 1) },
          colors = FilterChipDefaults.filterChipColors(
            selectedContainerColor = FambaSlateDark,
            selectedLabelColor = Color.White,
          ),
        )
        FilterChip(
          selected = filterMode == 1,
          onClick = { filterMode = 1 },
          label = { Text("Waiting ($waitingCount)", style = MaterialTheme.typography.labelMedium, maxLines = 1) },
          colors = FilterChipDefaults.filterChipColors(
            selectedContainerColor = FambaAmber,
            selectedLabelColor = Color.White,
          ),
        )
        FilterChip(
          selected = filterMode == 2,
          onClick = { filterMode = 2 },
          label = { Text("Boarded ($boardedCount)", style = MaterialTheme.typography.labelMedium, maxLines = 1) },
          colors = FilterChipDefaults.filterChipColors(
            selectedContainerColor = FambaEmerald,
            selectedLabelColor = Color.White,
          ),
        )
      }
    }

    if (filtered.isEmpty()) {
      Box(
        modifier = Modifier
          .fillMaxSize()
          .padding(32.dp),
        contentAlignment = Alignment.Center,
      ) {
        Text(
          text = "No matching passengers found.",
          style = MaterialTheme.typography.bodyLarge,
          color = FambaSlateMuted,
        )
      }
    } else {
      LazyColumn(
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 4.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        items(filtered, key = { it.id }) { ticket ->
          val isBoarded = ticket.status == "BOARDED" || ticket.status == "ALIGHTED"
          val originCity = parseStopLabel(ticket.originStopName).city.ifBlank { ticket.originStopName }
          val destCity = parseStopLabel(ticket.destinationStopName).city.ifBlank { ticket.destinationStopName }

          Card(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(16.dp),
            colors = CardDefaults.cardColors(containerColor = Color.White),
            border = BorderStroke(1.dp, FambaBorder),
          ) {
            Column(
              modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
              verticalArrangement = Arrangement.spacedBy(5.dp),
            ) {
              // Row 1: Name on left + Boarded/Check In badge on top-right
              Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Text(
                  text = ticket.passengerName.ifBlank { "Passenger" },
                  style = MaterialTheme.typography.titleMedium,
                  fontWeight = FontWeight.Bold,
                  color = FambaSlateDark,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                  modifier = Modifier.weight(1f),
                )

                Spacer(modifier = Modifier.width(8.dp))

                if (isBoarded) {
                  Row(
                    modifier = Modifier
                      .clip(RoundedCornerShape(999.dp))
                      .background(FambaEmeraldLight)
                      .padding(horizontal = 10.dp, vertical = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                  ) {
                    Icon(
                      imageVector = Icons.Default.Check,
                      contentDescription = null,
                      tint = FambaEmerald,
                      modifier = Modifier.size(13.dp),
                    )
                    Spacer(modifier = Modifier.width(4.dp))
                    Text(
                      text = "Boarded",
                      style = MaterialTheme.typography.labelMedium,
                      color = FambaEmerald,
                      maxLines = 1,
                      softWrap = false,
                    )
                  }
                } else {
                  Button(
                    onClick = { onManualBoard(ticket) },
                    enabled = !isBoardingLocked,
                    colors = ButtonDefaults.buttonColors(containerColor = FambaEmerald),
                    shape = RoundedCornerShape(10.dp),
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
                    modifier = Modifier.height(34.dp),
                  ) {
                    Text(
                      text = if (isBoardingLocked) "Locked" else "Check In",
                      style = MaterialTheme.typography.labelMedium,
                      maxLines = 1,
                      softWrap = false,
                    )
                  }
                }
              }

              // Row 2: Full-width sleek city-to-city route (never wraps vertically!)
              Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Text(
                  text = originCity,
                  style = MaterialTheme.typography.bodyMedium,
                  color = FambaSlateMid,
                  fontWeight = FontWeight.SemiBold,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
                Icon(
                  imageVector = Icons.AutoMirrored.Filled.ArrowForward,
                  contentDescription = "to",
                  tint = FambaEmerald,
                  modifier = Modifier
                    .padding(horizontal = 6.dp)
                    .size(14.dp),
                )
                Text(
                  text = destCity,
                  style = MaterialTheme.typography.bodyMedium,
                  color = FambaSlateMid,
                  fontWeight = FontWeight.SemiBold,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }

              // Row 3: Ticket Code + Phone
              Text(
                text = buildString {
                  append(ticket.ticketCode)
                  if (ticket.passengerPhone.isNotBlank()) {
                    append("  •  ${ticket.passengerPhone}")
                  }
                },
                style = MaterialTheme.typography.bodySmall,
                color = FambaSlateMuted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
          }
        }
      }
    }
  }
}

@Composable
private fun StopsTabContent(
  stops: List<StopSummaryDto>,
) {
  LazyColumn(
    contentPadding = PaddingValues(14.dp),
    verticalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    items(stops, key = { it.stopOrder }) { stop ->
      val parsed = parseStopLabel(stop.stopName)
      Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = Color.White),
        border = BorderStroke(1.dp, FambaBorder),
      ) {
        Column(modifier = Modifier.padding(16.dp)) {
          Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
              modifier = Modifier
                .size(28.dp)
                .clip(CircleShape)
                .background(FambaSlateDark),
              contentAlignment = Alignment.Center,
            ) {
              Text(
                text = "${stop.stopOrder + 1}",
                style = MaterialTheme.typography.labelMedium,
                color = Color.White,
              )
            }
            Spacer(modifier = Modifier.width(10.dp))
            Column {
              Text(
                text = parsed.city.ifBlank { stop.stopName },
                style = MaterialTheme.typography.titleLarge,
                color = FambaSlateDark,
              )
              if (!parsed.terminal.isNullOrBlank()) {
                Text(
                  text = parsed.terminal,
                  style = MaterialTheme.typography.bodySmall,
                  color = FambaSlateMuted,
                )
              }
            }
          }
          Spacer(modifier = Modifier.height(12.dp))
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            StopMetricBox(
              label = "Boarding",
              value = "${stop.boardingCount}",
              bg = FambaEmeraldLight,
              fg = FambaEmerald,
              modifier = Modifier.weight(1f),
            )
            StopMetricBox(
              label = "Getting Off",
              value = "${stop.alightingCount}",
              bg = FambaAmberLight,
              fg = FambaAmber,
              modifier = Modifier.weight(1f),
            )
            StopMetricBox(
              label = "Boarded",
              value = "${stop.boardedSoFar}",
              bg = FambaSurface,
              fg = FambaSlateDark,
              modifier = Modifier.weight(1f),
            )
          }
        }
      }
    }
  }
}

@Composable
private fun StopMetricBox(
  label: String,
  value: String,
  bg: Color,
  fg: Color,
  modifier: Modifier = Modifier,
) {
  Column(
    modifier = modifier
      .clip(RoundedCornerShape(12.dp))
      .background(bg)
      .padding(vertical = 10.dp, horizontal = 8.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    Text(
      text = value,
      style = MaterialTheme.typography.headlineSmall,
      fontWeight = FontWeight.ExtraBold,
      color = fg,
    )
    Text(
      text = label,
      style = MaterialTheme.typography.labelSmall,
      color = fg,
      maxLines = 1,
      softWrap = false,
    )
  }
}
