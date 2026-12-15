package zw.famba.conductor.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import zw.famba.conductor.ui.theme.FambaCrimson
import zw.famba.conductor.ui.theme.FambaCrimsonLight
import zw.famba.conductor.ui.theme.FambaEmerald
import zw.famba.conductor.ui.theme.FambaSlateDark
import zw.famba.conductor.ui.theme.FambaSlateMuted

@Composable
fun LoginScreen(
  state: ConductorUiState,
  onLogin: (email: String, password: String, serverUrl: String) -> Unit,
) {
  var email by remember { mutableStateOf("") }
  var password by remember { mutableStateOf("") }
  var passwordVisible by remember { mutableStateOf(false) }
  var serverUrl by remember(state.baseUrl) { mutableStateOf(state.baseUrl) }
  var showServerSettings by remember { mutableStateOf(false) }

  Surface(
    modifier = Modifier.fillMaxSize(),
    color = FambaSlateDark,
  ) {
    Column(
      modifier = Modifier
        .fillMaxSize()
        .verticalScroll(rememberScrollState())
        .padding(horizontal = 24.dp, vertical = 48.dp),
      horizontalAlignment = Alignment.CenterHorizontally,
      verticalArrangement = Arrangement.Center,
    ) {
      Box(
        modifier = Modifier
          .size(68.dp)
          .clip(RoundedCornerShape(18.dp))
          .background(FambaEmerald),
        contentAlignment = Alignment.Center,
      ) {
        Icon(
          imageVector = Icons.Default.CheckCircle,
          contentDescription = null,
          tint = Color.White,
          modifier = Modifier.size(38.dp),
        )
      }

      Spacer(modifier = Modifier.height(16.dp))

      Text(
        text = "Famba Conductor",
        style = MaterialTheme.typography.displaySmall,
        color = Color.White,
      )
      Text(
        text = "On-Board Boarding & Ticket Scanner • v1.4",
        style = MaterialTheme.typography.bodyMedium,
        color = Color.White.copy(alpha = 0.72f),
      )

      Spacer(modifier = Modifier.height(28.dp))

      Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(24.dp),
        colors = CardDefaults.cardColors(containerColor = Color.White),
      ) {
        Column(
          modifier = Modifier.padding(22.dp),
          verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
          Text(
            text = "Conductor Sign In",
            style = MaterialTheme.typography.titleLarge,
            fontWeight = FontWeight.Bold,
            color = FambaSlateDark,
          )
          Text(
            text = "Use the conductor account issued by your bus operator.",
            fontSize = 13.sp,
            color = FambaSlateMuted,
          )

          if (!state.errorMessage.isNullOrBlank()) {
            Box(
              modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(FambaCrimsonLight)
                .padding(12.dp),
            ) {
              Text(
                text = state.errorMessage,
                color = FambaCrimson,
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium,
              )
            }
          }

          OutlinedTextField(
            value = email,
            onValueChange = { email = it },
            label = { Text("Email Address") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
            modifier = Modifier.fillMaxWidth(),
          )

          OutlinedTextField(
            value = password,
            onValueChange = { password = it },
            label = { Text("Password") },
            singleLine = true,
            visualTransformation = if (passwordVisible) VisualTransformation.None else PasswordVisualTransformation(),
            trailingIcon = {
              TextButton(onClick = { passwordVisible = !passwordVisible }) {
                Text(if (passwordVisible) "Hide" else "Show", fontSize = 12.sp)
              }
            },
            modifier = Modifier.fillMaxWidth(),
          )

          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.End,
          ) {
            TextButton(onClick = { showServerSettings = !showServerSettings }) {
              Icon(
                imageVector = Icons.Default.Settings,
                contentDescription = null,
                modifier = Modifier.size(16.dp),
              )
              Spacer(modifier = Modifier.size(6.dp))
              Text(if (showServerSettings) "Hide Connection" else "Connection Settings", fontSize = 12.sp)
            }
          }

          if (showServerSettings) {
            OutlinedTextField(
              value = serverUrl,
              onValueChange = { serverUrl = it },
              label = { Text("Famba Server Address") },
              supportingText = { Text("Default: https://api.famba.co.zw") },
              singleLine = true,
              modifier = Modifier.fillMaxWidth(),
            )
          }

          Button(
            onClick = { onLogin(email, password, serverUrl) },
            enabled = !state.isLoading,
            colors = ButtonDefaults.buttonColors(containerColor = FambaEmerald),
            shape = RoundedCornerShape(14.dp),
            modifier = Modifier
              .fillMaxWidth()
              .height(52.dp),
          ) {
            if (state.isLoading) {
              CircularProgressIndicator(
                color = Color.White,
                strokeWidth = 2.5.dp,
                modifier = Modifier.size(22.dp),
              )
            } else {
              Text("Sign In", fontSize = 16.sp, fontWeight = FontWeight.Bold)
            }
          }
        }
      }
    }
  }
}
