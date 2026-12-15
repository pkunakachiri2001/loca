package zw.famba.conductor.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.automirrored.filled.ExitToApp
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.DateRange
import androidx.compose.material.icons.filled.Place
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import zw.famba.conductor.data.BusStopDto
import zw.famba.conductor.data.ConductorTripSummaryDto
import zw.famba.conductor.ui.theme.FambaAmber
import zw.famba.conductor.ui.theme.FambaAmberLight
import zw.famba.conductor.ui.theme.FambaBorder
import zw.famba.conductor.ui.theme.FambaCrimson
import zw.famba.conductor.ui.theme.FambaCrimsonLight
import zw.famba.conductor.ui.theme.FambaEmerald
import zw.famba.conductor.ui.theme.FambaEmeraldLight
import zw.famba.conductor.ui.theme.FambaSlateDark
import zw.famba.conductor.ui.theme.FambaSlateMid
import zw.famba.conductor.ui.theme.FambaSlateMuted
import zw.famba.conductor.ui.theme.FambaSurface

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TripsScreen(
  state: ConductorUiState,
  onRefresh: () -> Unit,
  onOpenTrip: (String) -> Unit,
  onLogout: () -> Unit,
) {
  val today = remember { todayHarareDate() }
  val tomorrow = remember(today) { today.plusDays(1) }

  var selectedDayTab by remember { mutableIntStateOf(0) } // 0 = Today, 1 = Tomorrow
  var confirmTomorrowTrip by remember { mutableStateOf<ConductorTripSummaryDto?>(null) }
  var showLogoutDialog by remember { mutableStateOf(false) }

  val todayTrips = remember(state.trips, today) {
    state.trips
      .filter { trip ->
        val d = parseServiceDate(trip.serviceDate)
        d == today || (d != null && d.isBefore(today) && (trip.status == "BOARDING" || trip.status == "DEPARTED"))
      }
      .sortedBy { it.departureTime }
  }

  val tomorrowTrips = remember(state.trips, tomorrow) {
    state.trips
      .filter { parseServiceDate(it.serviceDate) == tomorrow }
      .sortedBy { it.departureTime }
  }

  val displayedTrips = if (selectedDayTab == 0) todayTrips else tomorrowTrips
  val totalBooked = remember(displayedTrips) { displayedTrips.sumOf { it.counts.paid } }
  val totalBoarded = remember(displayedTrips) { displayedTrips.sumOf { it.counts.boarded } }
  val allCached = remember(displayedTrips, state.cachedTripIds) {
    displayedTrips.isNotEmpty() && displayedTrips.all { state.cachedTripIds.contains(it.id) }
  }

  val activeDateLabel = if (selectedDayTab == 0) {
    "Today • ${formatFullDay(today)}"
  } else {
    "Tomorrow • ${formatFullDay(tomorrow)}"
  }

  Scaffold(
    containerColor = FambaSurface,
    topBar = {
      TopAppBar(
        colors = TopAppBarDefaults.topAppBarColors(
          containerColor = FambaSlateDark,
          titleContentColor = Color.White,
          actionIconContentColor = Color.White,
        ),
        title = {
          Column {
            Text(
              text = "Famba Conductor",
              style = MaterialTheme.typography.titleLarge,
              color = Color.White,
            )
            Text(
              text = state.user?.fullName.orEmpty(),
              style = MaterialTheme.typography.bodySmall,
              color = Color.White.copy(alpha = 0.72f),
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
        },
        actions = {
          IconButton(onClick = onRefresh, enabled = !state.isLoading) {
            Icon(Icons.Default.Refresh, contentDescription = "Refresh departures")
          }
          IconButton(onClick = { showLogoutDialog = true }) {
            Icon(Icons.AutoMirrored.Filled.ExitToApp, contentDescription = "Sign out")
          }
        },
      )
    },
  ) { innerPadding ->
    Column(
      modifier = Modifier
        .fillMaxSize()
        .padding(innerPadding),
    ) {
      // Deep Navy Shift Header & Today / Tomorrow Toggle
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .background(FambaSlateDark)
          .padding(start = 16.dp, end = 16.dp, top = 2.dp, bottom = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Row(
            modifier = Modifier.weight(1f),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Icon(
              imageVector = Icons.Default.DateRange,
              contentDescription = null,
              tint = FambaEmeraldLight,
              modifier = Modifier.size(16.dp),
            )
            Spacer(modifier = Modifier.width(6.dp))
            Text(
              text = activeDateLabel,
              style = MaterialTheme.typography.titleMedium,
              fontWeight = FontWeight.Bold,
              color = Color.White,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }

          if (state.totalPendingOfflineScans > 0) {
            Spacer(modifier = Modifier.width(8.dp))
            Box(
              modifier = Modifier
                .clip(RoundedCornerShape(999.dp))
                .background(FambaAmber)
                .padding(horizontal = 10.dp, vertical = 4.dp),
            ) {
              Text(
                text = "${state.totalPendingOfflineScans} unsynced",
                style = MaterialTheme.typography.labelSmall,
                color = Color.White,
                maxLines = 1,
                softWrap = false,
              )
            }
          }
        }

        // Clean 2-pill switcher: Today (default) vs Tomorrow
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(Color.White.copy(alpha = 0.12f))
            .padding(4.dp),
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          DaySegmentTab(
            label = "Today (${todayTrips.size})",
            selected = selectedDayTab == 0,
            onClick = { selectedDayTab = 0 },
            modifier = Modifier.weight(1f),
          )
          DaySegmentTab(
            label = "Tomorrow (${tomorrowTrips.size})",
            selected = selectedDayTab == 1,
            onClick = { selectedDayTab = 1 },
            modifier = Modifier.weight(1f),
          )
        }
      }

      if (state.isOfflineMode) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .background(FambaAmberLight)
            .padding(horizontal = 16.dp, vertical = 8.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Icon(Icons.Default.Warning, contentDescription = null, tint = FambaAmber, modifier = Modifier.size(16.dp))
          Spacer(modifier = Modifier.width(8.dp))
          Text(
            text = "Offline mode — downloaded trips remain ready for boarding.",
            style = MaterialTheme.typography.bodySmall,
            color = FambaSlateDark,
            fontWeight = FontWeight.SemiBold,
          )
        }
      }

      if (!state.errorMessage.isNullOrBlank()) {
        Box(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 8.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(FambaCrimsonLight)
            .padding(12.dp),
        ) {
          Text(
            text = state.errorMessage,
            style = MaterialTheme.typography.bodySmall,
            color = FambaCrimson,
            fontWeight = FontWeight.Medium,
          )
        }
      }

      if (state.isLoading && state.trips.isEmpty()) {
        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
          CircularProgressIndicator(color = FambaEmerald)
        }
      } else if (displayedTrips.isEmpty()) {
        Box(
          modifier = Modifier
            .fillMaxSize()
            .padding(32.dp),
          contentAlignment = Alignment.Center,
        ) {
          Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Box(
              modifier = Modifier
                .size(64.dp)
                .clip(CircleShape)
                .background(FambaEmeraldLight),
              contentAlignment = Alignment.Center,
            ) {
              Icon(
                imageVector = Icons.Default.Place,
                contentDescription = null,
                tint = FambaEmerald,
                modifier = Modifier.size(32.dp),
              )
            }
            Spacer(modifier = Modifier.height(14.dp))
            Text(
              text = if (selectedDayTab == 0) "No departures scheduled today" else "No departures scheduled tomorrow",
              style = MaterialTheme.typography.headlineSmall,
              color = FambaSlateDark,
              textAlign = TextAlign.Center,
            )
            Spacer(modifier = Modifier.height(6.dp))
            Text(
              text = if (selectedDayTab == 0 && tomorrowTrips.isNotEmpty()) {
                "You have ${tomorrowTrips.size} departure(s) assigned for tomorrow. Tap Tomorrow above to preview."
              } else {
                "Once your bus operator assigns you to a departure, tap refresh at the top."
              },
              style = MaterialTheme.typography.bodyMedium,
              color = FambaSlateMuted,
              textAlign = TextAlign.Center,
            )
            if (selectedDayTab == 0 && tomorrowTrips.isNotEmpty()) {
              Spacer(modifier = Modifier.height(16.dp))
              OutlinedButton(
                onClick = { selectedDayTab = 1 },
                shape = RoundedCornerShape(12.dp),
                border = BorderStroke(1.dp, FambaEmerald),
              ) {
                Text("View Tomorrow's Departures", color = FambaEmerald, fontWeight = FontWeight.Bold)
              }
            }
          }
        }
      } else {
        LazyColumn(
          modifier = Modifier.fillMaxSize(),
          contentPadding = PaddingValues(16.dp),
          verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
          // 3-Tile Shift KPI Summary Bar (matches Edge-to-Edge Transit Crew mockup)
          item(key = "kpi-row") {
            Row(
              modifier = Modifier.fillMaxWidth(),
              horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
              ShiftKpiTile(
                value = "${displayedTrips.size}",
                label = if (displayedTrips.size == 1) "Departure" else "Departures",
                modifier = Modifier.weight(1f),
              )
              ShiftKpiTile(
                value = "$totalBooked",
                label = "Booked",
                modifier = Modifier.weight(1f),
              )
              ShiftKpiTile(
                value = "$totalBoarded",
                label = "Boarded",
                accent = FambaEmerald,
                modifier = Modifier.weight(1f),
              )
            }
          }

          items(displayedTrips, key = { it.id }) { trip ->
            val isTomorrow = selectedDayTab == 1
            val isOfflineReady = state.cachedTripIds.contains(trip.id)
            BoardingPassTripCard(
              trip = trip,
              isTomorrow = isTomorrow,
              isOfflineReady = isOfflineReady,
              onOpen = {
                if (isTomorrow) {
                  confirmTomorrowTrip = trip
                } else {
                  onOpenTrip(trip.id)
                }
              },
            )
          }

          // Bottom Shift Readiness Operational Card (utilizes lower screen cleanly with real live info)
          item(key = "shift-readiness") {
            ShiftReadinessCard(
              trips = displayedTrips,
              allCached = allCached,
              isOfflineMode = state.isOfflineMode,
              pendingScans = state.totalPendingOfflineScans,
            )
          }
        }
      }
    }
  }

  // Safety guard before opening a tomorrow trip
  val pendingTomorrow = confirmTomorrowTrip
  if (pendingTomorrow != null) {
    val endpoints = extractRouteEndpoints(pendingTomorrow.route?.name, pendingTomorrow.route?.stops.orEmpty())
    val routeTitle = if (endpoints.destination.isNotBlank()) {
      "${endpoints.origin} to ${endpoints.destination}"
    } else {
      endpoints.origin
    }
    AlertDialog(
      onDismissRequest = { confirmTomorrowTrip = null },
      title = {
        Text(
          text = "Tomorrow's Departure",
          style = MaterialTheme.typography.titleLarge,
          color = FambaSlateDark,
        )
      },
      text = {
        Text(
          text = "$routeTitle departs tomorrow (${formatDayHeader(tomorrow)}) at ${formatHarareTime(pendingTomorrow.departureTime)} CAT. Open its manifest to preview or pre-download?",
          style = MaterialTheme.typography.bodyMedium,
          color = FambaSlateMid,
        )
      },
      confirmButton = {
        Button(
          onClick = {
            val id = pendingTomorrow.id
            confirmTomorrowTrip = null
            onOpenTrip(id)
          },
          colors = ButtonDefaults.buttonColors(containerColor = FambaSlateDark),
        ) {
          Text("Open Manifest")
        }
      },
      dismissButton = {
        TextButton(onClick = { confirmTomorrowTrip = null }) {
          Text("Cancel", color = FambaSlateMuted)
        }
      },
    )
  }

  // Safe Sign-Out Confirmation (prevents wiping unsynced offline scans)
  if (showLogoutDialog) {
    val hasPending = state.totalPendingOfflineScans > 0
    AlertDialog(
      onDismissRequest = { showLogoutDialog = false },
      title = {
        Text(
          text = if (hasPending) "Unsynced Offline Scans!" else "Sign Out?",
          style = MaterialTheme.typography.titleLarge,
          color = if (hasPending) FambaCrimson else FambaSlateDark,
        )
      },
      text = {
        Text(
          text = if (hasPending) {
            "You have ${state.totalPendingOfflineScans} offline boarding scan(s) saved on this phone that have not been uploaded yet. Signing out will permanently delete them. Connect to internet and sync first."
          } else {
            "Are you sure you want to sign out of ${state.user?.fullName ?: "this conductor account"}?"
          },
          style = MaterialTheme.typography.bodyMedium,
          color = FambaSlateMid,
        )
      },
      confirmButton = {
        Button(
          onClick = {
            showLogoutDialog = false
            onLogout()
          },
          colors = ButtonDefaults.buttonColors(
            containerColor = if (hasPending) FambaCrimson else FambaSlateDark,
          ),
        ) {
          Text(if (hasPending) "Sign Out Anyway" else "Sign Out")
        }
      },
      dismissButton = {
        TextButton(onClick = { showLogoutDialog = false }) {
          Text("Stay Signed In", color = FambaEmerald, fontWeight = FontWeight.Bold)
        }
      },
    )
  }
}

@Composable
private fun ShiftKpiTile(
  value: String,
  label: String,
  accent: Color = FambaSlateDark,
  modifier: Modifier = Modifier,
) {
  Card(
    modifier = modifier,
    shape = RoundedCornerShape(14.dp),
    colors = CardDefaults.cardColors(containerColor = Color.White),
    border = BorderStroke(1.dp, FambaBorder),
    elevation = CardDefaults.cardElevation(defaultElevation = 1.dp),
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(vertical = 12.dp, horizontal = 8.dp),
      horizontalAlignment = Alignment.CenterHorizontally,
    ) {
      Text(
        text = value,
        style = MaterialTheme.typography.headlineMedium,
        fontWeight = FontWeight.ExtraBold,
        color = accent,
        maxLines = 1,
        softWrap = false,
      )
      Text(
        text = label,
        style = MaterialTheme.typography.bodySmall,
        color = FambaSlateMuted,
        maxLines = 1,
        softWrap = false,
      )
    }
  }
}

@Composable
private fun DaySegmentTab(
  label: String,
  selected: Boolean,
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
) {
  Surface(
    onClick = onClick,
    modifier = modifier.height(38.dp),
    shape = RoundedCornerShape(9.dp),
    color = if (selected) FambaEmerald else Color.Transparent,
  ) {
    Box(contentAlignment = Alignment.Center) {
      Text(
        text = label,
        style = MaterialTheme.typography.labelLarge,
        color = if (selected) Color.White else Color.White.copy(alpha = 0.72f),
        maxLines = 1,
        softWrap = false,
      )
    }
  }
}

@Composable
private fun BoardingPassTripCard(
  trip: ConductorTripSummaryDto,
  isTomorrow: Boolean,
  isOfflineReady: Boolean,
  onOpen: () -> Unit,
) {
  val endpoints = remember(trip.route) {
    extractRouteEndpoints(trip.route?.name, trip.route?.stops.orEmpty())
  }
  val departureLabel = remember(trip.departureTime) { formatHarareTime(trip.departureTime) }
  val arrivalLabel = remember(trip.estimatedArrivalTime) {
    trip.estimatedArrivalTime?.let { formatHarareTime(it) }
  }
  val durationLabel = remember(trip.departureTime, trip.estimatedArrivalTime) {
    formatDurationLabel(trip.departureTime, trip.estimatedArrivalTime)
  }
  val sortedStops = remember(trip.route?.stops) {
    trip.route?.stops.orEmpty().sortedBy { it.stopOrder }
  }

  val paid = trip.counts.paid
  val boarded = trip.counts.boarded
  val remaining = (paid - boarded).coerceAtLeast(0)
  val progress = if (paid > 0) (boarded.toFloat() / paid.toFloat()).coerceIn(0f, 1f) else 0f

  val statusLabel = when {
    isTomorrow -> "SCHEDULED TOMORROW"
    trip.status == "BOARDING" -> "BOARDING NOW"
    trip.status == "DEPARTED" -> "IN TRANSIT"
    else -> "SCHEDULED TODAY"
  }
  val statusDotColor = when {
    isTomorrow -> FambaAmber
    trip.status == "BOARDING" || trip.status == "DEPARTED" -> FambaEmerald
    else -> FambaEmerald
  }

  Card(
    modifier = Modifier
      .fillMaxWidth()
      .clickable(onClick = onOpen),
    shape = RoundedCornerShape(20.dp),
    colors = CardDefaults.cardColors(containerColor = Color.White),
    border = BorderStroke(1.dp, FambaBorder),
    elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
  ) {
    Column(
      modifier = Modifier.padding(18.dp),
      verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
      // Row 1: Dedicated single-line Status Strip (NEVER shares width with dates -> zero wrapping!)
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Row(
          modifier = Modifier.weight(1f),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Box(
            modifier = Modifier
              .size(8.dp)
              .clip(CircleShape)
              .background(statusDotColor),
          )
          Spacer(modifier = Modifier.width(6.dp))
          Text(
            text = statusLabel,
            style = MaterialTheme.typography.labelSmall,
            color = FambaSlateDark,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }

        if (isOfflineReady) {
          Spacer(modifier = Modifier.width(8.dp))
          Row(
            modifier = Modifier
              .clip(RoundedCornerShape(999.dp))
              .background(FambaEmeraldLight)
              .padding(horizontal = 10.dp, vertical = 4.dp),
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
              text = "Ready Offline",
              style = MaterialTheme.typography.labelSmall,
              color = FambaEmerald,
              maxLines = 1,
              softWrap = false,
            )
          }
        }
      }

      // Row 2: Airline Boarding-Pass Symmetric Time Header (06:00 AM — 6h 00m — 12:00 PM)
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Column {
          Text(
            text = departureLabel,
            style = MaterialTheme.typography.headlineMedium,
            fontWeight = FontWeight.ExtraBold,
            color = FambaSlateDark,
            maxLines = 1,
            softWrap = false,
          )
          Text(
            text = "CAT",
            style = MaterialTheme.typography.labelSmall,
            color = FambaEmerald,
          )
        }

        if (!arrivalLabel.isNullOrBlank()) {
          Row(
            modifier = Modifier
              .weight(1f)
              .padding(horizontal = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            HorizontalDivider(modifier = Modifier.weight(1f), color = FambaBorder)
            if (!durationLabel.isNullOrBlank()) {
              Text(
                text = durationLabel,
                style = MaterialTheme.typography.bodySmall,
                color = FambaSlateMuted,
                maxLines = 1,
                softWrap = false,
                modifier = Modifier.padding(horizontal = 6.dp),
              )
            }
            HorizontalDivider(modifier = Modifier.weight(1f), color = FambaBorder)
          }

          Column(horizontalAlignment = Alignment.End) {
            Text(
              text = arrivalLabel,
              style = MaterialTheme.typography.headlineMedium,
              fontWeight = FontWeight.ExtraBold,
              color = FambaSlateDark,
              maxLines = 1,
              softWrap = false,
            )
            Text(
              text = "CAT",
              style = MaterialTheme.typography.labelSmall,
              color = FambaSlateMuted,
            )
          }
        }
      }

      // Row 3: Balanced 2-column FROM -> TO route (weight(1f) each -> impossible to crush!)
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Column(modifier = Modifier.weight(1f)) {
          Text(
            text = "FROM",
            style = MaterialTheme.typography.labelSmall,
            color = FambaSlateMuted,
          )
          Text(
            text = endpoints.origin,
            style = MaterialTheme.typography.titleLarge,
            fontWeight = FontWeight.ExtraBold,
            color = FambaSlateDark,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
          if (!endpoints.originTerminal.isNullOrBlank()) {
            Text(
              text = endpoints.originTerminal,
              style = MaterialTheme.typography.bodySmall,
              color = FambaSlateMuted,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }

        if (endpoints.destination.isNotBlank()) {
          Box(
            modifier = Modifier
              .padding(horizontal = 10.dp)
              .size(34.dp)
              .clip(CircleShape)
              .background(FambaEmerald),
            contentAlignment = Alignment.Center,
          ) {
            Icon(
              imageVector = Icons.AutoMirrored.Filled.ArrowForward,
              contentDescription = "to",
              tint = Color.White,
              modifier = Modifier.size(18.dp),
            )
          }

          Column(
            modifier = Modifier.weight(1f),
            horizontalAlignment = Alignment.End,
          ) {
            Text(
              text = "TO",
              style = MaterialTheme.typography.labelSmall,
              color = FambaSlateMuted,
            )
            Text(
              text = endpoints.destination,
              style = MaterialTheme.typography.titleLarge,
              fontWeight = FontWeight.ExtraBold,
              color = FambaSlateDark,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
            if (!endpoints.destinationTerminal.isNullOrBlank()) {
              Text(
                text = endpoints.destinationTerminal,
                style = MaterialTheme.typography.bodySmall,
                color = FambaSlateMuted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
          }
        }
      }

      // Row 4: Compact Horizontal Route Stop Ribbon
      if (sortedStops.size >= 2) {
        RouteStopsRibbon(stops = sortedStops)
      }

      HorizontalDivider(color = FambaBorder)

      // Row 5: Coach details + Progress Bar
      Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        val coachParts = listOfNotNull(
          trip.bus?.fleetNumber?.takeIf { it.isNotBlank() },
          trip.bus?.registrationNumber?.takeIf { it.isNotBlank() },
          trip.bus?.name?.takeIf { it.isNotBlank() },
        )
        if (coachParts.isNotEmpty()) {
          Text(
            text = coachParts.joinToString("  •  "),
            style = MaterialTheme.typography.bodyMedium,
            color = FambaSlateMid,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }

        LinearProgressIndicator(
          progress = { progress },
          modifier = Modifier
            .fillMaxWidth()
            .height(7.dp)
            .clip(RoundedCornerShape(999.dp)),
          color = FambaEmerald,
          trackColor = Color(0xFFE2E8F0),
          strokeCap = StrokeCap.Round,
        )

        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.SpaceBetween,
        ) {
          Text(
            text = "$boarded of $paid boarded",
            style = MaterialTheme.typography.bodySmall,
            color = FambaSlateDark,
            fontWeight = FontWeight.SemiBold,
          )
          Text(
            text = "$remaining left • ${trip.onlineSeatCap} cap",
            style = MaterialTheme.typography.bodySmall,
            color = if (remaining > 0) FambaEmerald else FambaSlateMuted,
            fontWeight = FontWeight.SemiBold,
          )
        }
      }

      // Row 6: Full-Width Primary CTA
      if (isTomorrow) {
        OutlinedButton(
          onClick = onOpen,
          modifier = Modifier
            .fillMaxWidth()
            .height(48.dp),
          shape = RoundedCornerShape(14.dp),
          border = BorderStroke(1.5.dp, FambaSlateDark),
        ) {
          Text(
            text = "Preview Tomorrow's Manifest",
            style = MaterialTheme.typography.labelLarge,
            color = FambaSlateDark,
          )
        }
      } else {
        Button(
          onClick = onOpen,
          modifier = Modifier
            .fillMaxWidth()
            .height(50.dp),
          shape = RoundedCornerShape(14.dp),
          colors = ButtonDefaults.buttonColors(containerColor = FambaEmerald),
        ) {
          Icon(
            imageVector = Icons.Default.CheckCircle,
            contentDescription = null,
            modifier = Modifier.size(18.dp),
          )
          Spacer(modifier = Modifier.width(8.dp))
          Text(
            text = "Start Boarding & Scan",
            style = MaterialTheme.typography.labelLarge,
            fontSize = 15.sp,
          )
        }
      }
    }
  }
}

@Composable
private fun RouteStopsRibbon(stops: List<BusStopDto>) {
  val visibleStops = if (stops.size <= 5) stops else listOf(stops.first(), stops[stops.size / 2], stops.last())
  Surface(
    modifier = Modifier.fillMaxWidth(),
    shape = RoundedCornerShape(12.dp),
    color = FambaSurface,
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 12.dp, vertical = 10.dp),
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        visibleStops.forEachIndexed { idx, _ ->
          Box(
            modifier = Modifier
              .size(if (idx == 0 || idx == visibleStops.lastIndex) 10.dp else 8.dp)
              .clip(CircleShape)
              .background(FambaEmerald),
          )
          if (idx < visibleStops.lastIndex) {
            Box(
              modifier = Modifier
                .weight(1f)
                .height(2.dp)
                .background(FambaEmerald.copy(alpha = 0.35f)),
            )
          }
        }
      }

      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
      ) {
        visibleStops.forEachIndexed { idx, stop ->
          val city = parseStopLabel(stop.displayName).city
          Text(
            text = city,
            style = MaterialTheme.typography.labelSmall,
            color = if (idx == 0 || idx == visibleStops.lastIndex) FambaSlateDark else FambaSlateMuted,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            textAlign = when (idx) {
              0 -> TextAlign.Start
              visibleStops.lastIndex -> TextAlign.End
              else -> TextAlign.Center
            },
            modifier = Modifier.weight(1f),
          )
        }
      }
    }
  }
}

@Composable
private fun ShiftReadinessCard(
  trips: List<ConductorTripSummaryDto>,
  allCached: Boolean,
  isOfflineMode: Boolean,
  pendingScans: Int,
) {
  val totalCap = trips.sumOf { it.onlineSeatCap }
  val totalCoachSeats = trips.sumOf { it.totalCapacity }

  Card(
    modifier = Modifier.fillMaxWidth(),
    shape = RoundedCornerShape(18.dp),
    colors = CardDefaults.cardColors(containerColor = Color.White),
    border = BorderStroke(1.dp, FambaBorder),
  ) {
    Column(
      modifier = Modifier.padding(16.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = "Shift Readiness",
          style = MaterialTheme.typography.titleMedium,
          fontWeight = FontWeight.Bold,
          color = FambaSlateDark,
        )
        Box(
          modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(if (isOfflineMode) FambaAmberLight else FambaEmeraldLight)
            .padding(horizontal = 10.dp, vertical = 3.dp),
        ) {
          Text(
            text = if (isOfflineMode) "Offline Active" else "Connected",
            style = MaterialTheme.typography.labelSmall,
            color = if (isOfflineMode) FambaAmber else FambaEmerald,
            maxLines = 1,
            softWrap = false,
          )
        }
      }

      Text(
        text = buildString {
          append(if (allCached) "Offline manifests cached on this phone" else "Tap a departure once online to cache offline")
          append(" • ")
          append(if (pendingScans == 0) "0 scans pending upload" else "$pendingScans scan(s) queued to sync")
        },
        style = MaterialTheme.typography.bodySmall,
        color = FambaSlateMid,
      )

      if (totalCoachSeats > 0) {
        Text(
          text = "Online seat allocation: $totalCap of $totalCoachSeats total coach seats • Ed25519 offline verification enabled",
          style = MaterialTheme.typography.bodySmall,
          color = FambaSlateMuted,
        )
      }
    }
  }
}
