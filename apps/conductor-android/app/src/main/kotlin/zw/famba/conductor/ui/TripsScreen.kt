package zw.famba.conductor.ui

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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ExitToApp
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Place
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import zw.famba.conductor.data.ConductorTripSummaryDto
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
fun TripsScreen(
  state: ConductorUiState,
  onRefresh: () -> Unit,
  onOpenTrip: (String) -> Unit,
  onLogout: () -> Unit,
) {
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
            Text("Assigned Departures", fontWeight = FontWeight.Bold, fontSize = 18.sp)
            Text(
              text = state.user?.fullName.orEmpty(),
              color = Color.White.copy(alpha = 0.72f),
              fontSize = 12.sp,
            )
          }
        },
        actions = {
          IconButton(onClick = onRefresh, enabled = !state.isLoading) {
            Icon(Icons.Default.Refresh, contentDescription = "Refresh trips")
          }
          IconButton(onClick = onLogout) {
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
      if (state.isOfflineMode) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .background(FambaAmberLight)
            .padding(horizontal = 16.dp, vertical = 10.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Icon(Icons.Default.Warning, contentDescription = null, tint = FambaAmber, modifier = Modifier.size(18.dp))
          Spacer(modifier = Modifier.width(8.dp))
          Text(
            text = "Offline mode — tap any downloaded trip to continue boarding.",
            color = FambaSlateDark,
            fontSize = 13.sp,
            fontWeight = FontWeight.Medium,
          )
        }
      }

      if (!state.errorMessage.isNullOrBlank()) {
        Box(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 10.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(FambaCrimsonLight)
            .padding(12.dp),
        ) {
          Text(text = state.errorMessage, color = FambaCrimson, fontSize = 13.sp)
        }
      }

      if (state.isLoading && state.trips.isEmpty()) {
        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
          CircularProgressIndicator(color = FambaEmerald)
        }
      } else if (state.trips.isEmpty()) {
        Box(
          modifier = Modifier
            .fillMaxSize()
            .padding(32.dp),
          contentAlignment = Alignment.Center,
        ) {
          Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Icon(
              imageVector = Icons.Default.Place,
              contentDescription = null,
              tint = FambaSlateMuted,
              modifier = Modifier.size(56.dp),
            )
            Spacer(modifier = Modifier.height(12.dp))
            Text(
              text = "No trips assigned yet",
              fontSize = 18.sp,
              fontWeight = FontWeight.Bold,
              color = FambaSlateDark,
            )
            Spacer(modifier = Modifier.height(6.dp))
            Text(
              text = "Ask your bus operator to assign you to a scheduled departure, then tap refresh.",
              color = FambaSlateMuted,
              fontSize = 14.sp,
            )
          }
        }
      } else {
        LazyColumn(
          contentPadding = PaddingValues(16.dp),
          verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
          items(state.trips, key = { it.id }) { trip ->
            TripCard(trip = trip, onClick = { onOpenTrip(trip.id) })
          }
        }
      }
    }
  }
}

@Composable
private fun TripCard(
  trip: ConductorTripSummaryDto,
  onClick: () -> Unit,
) {
  Card(
    modifier = Modifier
      .fillMaxWidth()
      .clickable(onClick = onClick),
    shape = RoundedCornerShape(18.dp),
    colors = CardDefaults.cardColors(containerColor = Color.White),
    elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
  ) {
    Column(modifier = Modifier.padding(16.dp)) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = trip.tripCode,
          color = FambaEmerald,
          fontSize = 12.sp,
          fontWeight = FontWeight.Bold,
        )
        Box(
          modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(FambaEmeraldLight)
            .padding(horizontal = 10.dp, vertical = 4.dp),
        ) {
          Text(
            text = "${trip.counts.boarded} / ${trip.counts.paid} Boarded",
            color = FambaEmerald,
            fontSize = 12.sp,
            fontWeight = FontWeight.Bold,
          )
        }
      }

      Spacer(modifier = Modifier.height(6.dp))

      Text(
        text = trip.route?.name ?: "Scheduled Route",
        color = FambaSlateDark,
        fontSize = 18.sp,
        fontWeight = FontWeight.Bold,
      )

      Spacer(modifier = Modifier.height(4.dp))

      val busLabel = listOfNotNull(
        trip.bus?.name,
        trip.bus?.fleetNumber?.takeIf { it.isNotBlank() },
        trip.bus?.registrationNumber?.takeIf { it.isNotBlank() },
      ).joinToString(" • ")

      if (busLabel.isNotBlank()) {
        Text(text = busLabel, color = FambaSlateMuted, fontSize = 13.sp)
      }

      Spacer(modifier = Modifier.height(10.dp))

      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = "${trip.serviceDate.take(10)}  •  ${trip.departureTime.take(16).replace("T", " ")}",
          color = FambaSlateDark,
          fontSize = 13.sp,
          fontWeight = FontWeight.Medium,
        )
        Row(verticalAlignment = Alignment.CenterVertically) {
          Icon(
            imageVector = Icons.Default.CheckCircle,
            contentDescription = null,
            tint = FambaEmerald,
            modifier = Modifier.size(18.dp),
          )
          Spacer(modifier = Modifier.width(4.dp))
          Text(
            text = "Open Scanner",
            color = FambaEmerald,
            fontSize = 13.sp,
            fontWeight = FontWeight.Bold,
          )
        }
      }
    }
  }
}
