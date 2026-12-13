package zw.famba.conductor.ui

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Place
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Send
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import zw.famba.conductor.data.ManifestTicketDto
import zw.famba.conductor.data.ScanVerdictDto
import zw.famba.conductor.data.StopSummaryDto
import zw.famba.conductor.ui.theme.FambaAmber
import zw.famba.conductor.ui.theme.FambaAmberLight
import zw.famba.conductor.ui.theme.FambaCrimson
import zw.famba.conductor.ui.theme.FambaCrimsonLight
import zw.famba.conductor.ui.theme.FambaEmerald
import zw.famba.conductor.ui.theme.FambaEmeraldLight
import zw.famba.conductor.ui.theme.FambaSlateDark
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
) {
  val manifest = state.activeManifest
  var activeTab by remember { mutableIntStateOf(0) } // 0 = Scan, 1 = Passengers, 2 = Stops

  val boardedCount = manifest?.tickets?.count { it.status == "BOARDED" || it.status == "ALIGHTED" } ?: 0
  val totalPaid = manifest?.tickets?.size ?: 0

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
          IconButton(onClick = onBack) {
            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back to trips")
          }
        },
        title = {
          Column {
            Text(
              text = manifest?.trip?.routeName ?: "Boarding Scanner",
              fontWeight = FontWeight.Bold,
              fontSize = 16.sp,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
            Text(
              text = "${manifest?.trip?.tripCode.orEmpty()} • $boardedCount / $totalPaid boarded",
              color = Color.White.copy(alpha = 0.75f),
              fontSize = 12.sp,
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
                .padding(horizontal = 10.dp, vertical = 6.dp),
            ) {
              Row(verticalAlignment = Alignment.CenterVertically) {
                if (state.isSyncing) {
                  CircularProgressIndicator(
                    color = Color.White,
                    strokeWidth = 2.dp,
                    modifier = Modifier.size(14.dp),
                  )
                } else {
                  Icon(
                    Icons.Default.Send,
                    contentDescription = "Sync offline scans",
                    tint = Color.White,
                    modifier = Modifier.size(16.dp),
                  )
                }
                Spacer(modifier = Modifier.width(4.dp))
                Text(
                  text = "Sync (${state.pendingOfflineScanCount})",
                  color = Color.White,
                  fontSize = 12.sp,
                  fontWeight = FontWeight.Bold,
                )
              }
            }
            Spacer(modifier = Modifier.width(4.dp))
          }
          IconButton(onClick = onRefreshManifest, enabled = !state.isLoading) {
            Icon(Icons.Default.Refresh, contentDescription = "Refresh manifest")
          }
        },
      )
    },
    bottomBar = {
      NavigationBar(containerColor = Color.White) {
        NavigationBarItem(
          selected = activeTab == 0,
          onClick = { activeTab = 0 },
          icon = { Icon(Icons.Default.CheckCircle, contentDescription = null) },
          label = { Text("Scan") },
        )
        NavigationBarItem(
          selected = activeTab == 1,
          onClick = { activeTab = 1 },
          icon = { Icon(Icons.Default.Person, contentDescription = null) },
          label = { Text("Passengers ($boardedCount/$totalPaid)") },
        )
        NavigationBarItem(
          selected = activeTab == 2,
          onClick = { activeTab = 2 },
          icon = { Icon(Icons.Default.Place, contentDescription = null) },
          label = { Text("Stops") },
        )
      }
    },
  ) { innerPadding ->
    Column(
      modifier = Modifier
        .fillMaxSize()
        .padding(innerPadding),
    ) {
      // Status & Stop selector strip
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .background(Color.White)
          .padding(horizontal = 12.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Row(
          modifier = Modifier
            .weight(1f)
            .horizontalScroll(rememberScrollState()),
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          val stops = manifest?.trip?.stops.orEmpty()
          for (stop in stops) {
            val selected = state.selectedStopName == stop.stopName
            FilterChip(
              selected = selected,
              onClick = { onSelectStop(stop.stopName) },
              label = { Text(stop.stopName, fontSize = 12.sp) },
              colors = FilterChipDefaults.filterChipColors(
                selectedContainerColor = FambaEmerald,
                selectedLabelColor = Color.White,
              ),
            )
          }
        }

        Spacer(modifier = Modifier.width(8.dp))

        Box(
          modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(if (state.isOfflineMode) FambaAmberLight else FambaEmeraldLight)
            .clickable { onToggleOffline(!state.isOfflineMode) }
            .padding(horizontal = 10.dp, vertical = 6.dp),
        ) {
          Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(
              imageVector = if (state.isOfflineMode) Icons.Default.Warning else Icons.Default.Check,
              contentDescription = null,
              tint = if (state.isOfflineMode) FambaAmber else FambaEmerald,
              modifier = Modifier.size(14.dp),
            )
            Spacer(modifier = Modifier.width(4.dp))
            Text(
              text = if (state.isOfflineMode) "Offline" else "Online",
              color = if (state.isOfflineMode) FambaAmber else FambaEmerald,
              fontSize = 11.sp,
              fontWeight = FontWeight.Bold,
            )
          }
        }
      }

      if (!state.infoBanner.isNullOrBlank()) {
        Box(
          modifier = Modifier
            .fillMaxWidth()
            .background(FambaEmeraldLight)
            .padding(horizontal = 14.dp, vertical = 6.dp),
        ) {
          Text(text = state.infoBanner, color = FambaEmerald, fontSize = 12.sp, fontWeight = FontWeight.Medium)
        }
      }

      if (!state.errorMessage.isNullOrBlank()) {
        Box(
          modifier = Modifier
            .fillMaxWidth()
            .background(FambaCrimsonLight)
            .padding(horizontal = 14.dp, vertical = 6.dp),
        ) {
          Text(text = state.errorMessage, color = FambaCrimson, fontSize = 12.sp, fontWeight = FontWeight.Medium)
        }
      }

      Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
        when (activeTab) {
          0 -> ScanTabContent(
            state = state,
            onScanCode = onScanCode,
          )
          1 -> PassengersTabContent(
            tickets = manifest?.tickets.orEmpty(),
            onManualBoard = { ticket -> onScanCode(ticket.ticketCode) },
          )
          2 -> StopsTabContent(
            stops = manifest?.stopSummaries.orEmpty(),
          )
        }

        // High-contrast full-screen verdict overlay
        val verdict = state.lastVerdict
        if (verdict != null) {
          ScanVerdictOverlay(
            verdict = verdict,
            onDismiss = onDismissVerdict,
          )
        }
      }
    }
  }
}

@Composable
private fun ScanTabContent(
  state: ConductorUiState,
  onScanCode: (String) -> Unit,
) {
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

  Column(
    modifier = Modifier
      .fillMaxSize()
      .padding(14.dp),
    verticalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    if (hasCameraPermission) {
      CameraQrScannerView(
        isPaused = state.lastVerdict != null || state.isScanning,
        onQrScanned = onScanCode,
        modifier = Modifier
          .fillMaxWidth()
          .weight(1f),
      )
    } else {
      Card(
        modifier = Modifier
          .fillMaxWidth()
          .weight(1f),
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = FambaSlateDark),
      ) {
        Column(
          modifier = Modifier
            .fillMaxSize()
            .padding(24.dp),
          horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.Center,
        ) {
          Icon(
            imageVector = Icons.Default.CheckCircle,
            contentDescription = null,
            tint = Color.White,
            modifier = Modifier.size(54.dp),
          )
          Spacer(modifier = Modifier.height(12.dp))
          Text(
            text = "Camera Access Needed",
            color = Color.White,
            fontSize = 18.sp,
            fontWeight = FontWeight.Bold,
          )
          Spacer(modifier = Modifier.height(6.dp))
          Text(
            text = "Allow camera access to scan passenger QR tickets directly.",
            color = Color.White.copy(alpha = 0.78f),
            fontSize = 13.sp,
          )
          Spacer(modifier = Modifier.height(16.dp))
          Button(
            onClick = { permissionLauncher.launch(Manifest.permission.CAMERA) },
            colors = ButtonDefaults.buttonColors(containerColor = FambaEmerald),
            shape = RoundedCornerShape(12.dp),
          ) {
            Text("Enable Camera Scanner", fontWeight = FontWeight.Bold)
          }
        }
      }
    }

    // Manual 6-character code fallback card
    Card(
      modifier = Modifier.fillMaxWidth(),
      shape = RoundedCornerShape(16.dp),
      colors = CardDefaults.cardColors(containerColor = Color.White),
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        OutlinedTextField(
          value = manualCode,
          onValueChange = { manualCode = it.uppercase() },
          placeholder = { Text("Ticket code (e.g. FMB-7K29AP)") },
          singleLine = true,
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
          modifier = Modifier.height(54.dp),
        ) {
          Text("Verify", fontWeight = FontWeight.Bold)
        }
      }
    }
  }
}

@Composable
private fun ScanVerdictOverlay(
  verdict: ScanVerdictDto,
  onDismiss: () -> Unit,
) {
  val bg = if (verdict.valid) FambaEmerald else FambaCrimson
  val badgeText = when {
    verdict.valid && verdict.wasOfflineVerified -> "BOARDED (OFFLINE)"
    verdict.valid -> "VALID — ADMIT PASSENGER"
    verdict.result == "ALREADY_BOARDED" -> "ALREADY USED"
    verdict.result == "WRONG_TRIP" -> "WRONG BUS / TRIP"
    verdict.result == "CANCELLED" -> "TICKET CANCELLED"
    else -> "REJECTED"
  }

  Box(
    modifier = Modifier
      .fillMaxSize()
      .background(Color.Black.copy(alpha = 0.65f))
      .padding(20.dp),
    contentAlignment = Alignment.Center,
  ) {
    Card(
      modifier = Modifier.fillMaxWidth(),
      shape = RoundedCornerShape(24.dp),
      colors = CardDefaults.cardColors(containerColor = bg),
    ) {
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
      ) {
        Icon(
          imageVector = if (verdict.valid) Icons.Default.CheckCircle else Icons.Default.Clear,
          contentDescription = null,
          tint = Color.White,
          modifier = Modifier.size(64.dp),
        )
        Spacer(modifier = Modifier.height(10.dp))
        Text(
          text = badgeText,
          color = Color.White,
          fontSize = 22.sp,
          fontWeight = FontWeight.ExtraBold,
        )
        Spacer(modifier = Modifier.height(8.dp))
        Text(
          text = verdict.message,
          color = Color.White.copy(alpha = 0.92f),
          fontSize = 15.sp,
          fontWeight = FontWeight.Medium,
        )

        val ticket = verdict.ticket
        if (ticket != null) {
          Spacer(modifier = Modifier.height(16.dp))
          Column(
            modifier = Modifier
              .fillMaxWidth()
              .clip(RoundedCornerShape(16.dp))
              .background(Color.White.copy(alpha = 0.16f))
              .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
          ) {
            if (ticket.passengerName.isNotBlank()) {
              Text(
                text = ticket.passengerName,
                color = Color.White,
                fontSize = 18.sp,
                fontWeight = FontWeight.Bold,
              )
            }
            if (ticket.ticketCode.isNotBlank()) {
              Text(
                text = "Code: ${ticket.ticketCode}",
                color = Color.White.copy(alpha = 0.9f),
                fontSize = 14.sp,
              )
            }
            if (ticket.originStopName.isNotBlank() || ticket.destinationStopName.isNotBlank()) {
              Text(
                text = "${ticket.originStopName} → ${ticket.destinationStopName}",
                color = Color.White,
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
              )
            }
            if (ticket.passengerPhone.isNotBlank()) {
              Text(
                text = "Phone: ${ticket.passengerPhone}",
                color = Color.White.copy(alpha = 0.85f),
                fontSize = 13.sp,
              )
            }
          }
        }

        Spacer(modifier = Modifier.height(20.dp))

        Button(
          onClick = onDismiss,
          colors = ButtonDefaults.buttonColors(
            containerColor = Color.White,
            contentColor = bg,
          ),
          shape = RoundedCornerShape(14.dp),
          modifier = Modifier
            .fillMaxWidth()
            .height(52.dp),
        ) {
          Text("Scan Next Passenger", fontSize = 16.sp, fontWeight = FontWeight.ExtraBold)
        }
      }
    }
  }
}

@Composable
private fun PassengersTabContent(
  tickets: List<ManifestTicketDto>,
  onManualBoard: (ManifestTicketDto) -> Unit,
) {
  var searchQuery by remember { mutableStateOf("") }
  val filtered = remember(tickets, searchQuery) {
    val q = searchQuery.trim().lowercase()
    if (q.isEmpty()) tickets
    else tickets.filter {
      it.passengerName.lowercase().contains(q) ||
        it.ticketCode.lowercase().contains(q) ||
        it.passengerPhone.lowercase().contains(q)
    }
  }

  Column(modifier = Modifier.fillMaxSize()) {
    OutlinedTextField(
      value = searchQuery,
      onValueChange = { searchQuery = it },
      leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
      placeholder = { Text("Search passenger name, phone, or code") },
      singleLine = true,
      modifier = Modifier
        .fillMaxWidth()
        .padding(14.dp),
    )

    LazyColumn(
      contentPadding = PaddingValues(horizontal = 14.dp, vertical = 4.dp),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      items(filtered, key = { it.id }) { ticket ->
        val isBoarded = ticket.status == "BOARDED" || ticket.status == "ALIGHTED"
        Card(
          modifier = Modifier.fillMaxWidth(),
          shape = RoundedCornerShape(14.dp),
          colors = CardDefaults.cardColors(containerColor = Color.White),
        ) {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .padding(14.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Column(modifier = Modifier.weight(1f)) {
              Text(
                text = ticket.passengerName.ifBlank { "Passenger" },
                fontWeight = FontWeight.Bold,
                fontSize = 15.sp,
                color = FambaSlateDark,
              )
              Text(
                text = "${ticket.ticketCode} • ${ticket.originStopName} → ${ticket.destinationStopName}",
                fontSize = 12.sp,
                color = FambaSlateMuted,
              )
              if (ticket.passengerPhone.isNotBlank()) {
                Text(text = ticket.passengerPhone, fontSize = 12.sp, color = FambaSlateMuted)
              }
            }

            Spacer(modifier = Modifier.width(8.dp))

            if (isBoarded) {
              Box(
                modifier = Modifier
                  .clip(RoundedCornerShape(999.dp))
                  .background(FambaEmeraldLight)
                  .padding(horizontal = 10.dp, vertical = 6.dp),
              ) {
                Text("Boarded", color = FambaEmerald, fontSize = 12.sp, fontWeight = FontWeight.Bold)
              }
            } else {
              Button(
                onClick = { onManualBoard(ticket) },
                colors = ButtonDefaults.buttonColors(containerColor = FambaEmerald),
                shape = RoundedCornerShape(10.dp),
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
              ) {
                Text("Check In", fontSize = 12.sp, fontWeight = FontWeight.Bold)
              }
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
    verticalArrangement = Arrangement.spacedBy(10.dp),
  ) {
    items(stops, key = { it.stopOrder }) { stop ->
      Card(
        modifier = Modifier
          .fillMaxWidth()
          .border(1.dp, Color(0xFFE2E8F0), RoundedCornerShape(16.dp)),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = Color.White),
      ) {
        Column(modifier = Modifier.padding(16.dp)) {
          Text(
            text = "${stop.stopOrder + 1}. ${stop.stopName}",
            fontSize = 16.sp,
            fontWeight = FontWeight.Bold,
            color = FambaSlateDark,
          )
          Spacer(modifier = Modifier.height(10.dp))
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            StopMetricBox(
              label = "Boarding Here",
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
              bg = Color(0xFFE2E8F0),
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
    Text(text = value, color = fg, fontSize = 20.sp, fontWeight = FontWeight.ExtraBold)
    Text(text = label, color = fg, fontSize = 11.sp, fontWeight = FontWeight.Medium)
  }
}
