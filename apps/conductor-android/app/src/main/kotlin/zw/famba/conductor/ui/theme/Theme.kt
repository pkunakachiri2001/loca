package zw.famba.conductor.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val FambaLightColorScheme = lightColorScheme(
  primary = FambaEmerald,
  onPrimary = Color.White,
  primaryContainer = FambaEmeraldLight,
  onPrimaryContainer = FambaSlateDark,
  secondary = FambaSlateDark,
  onSecondary = Color.White,
  background = FambaSurface,
  onBackground = FambaSlateDark,
  surface = FambaCard,
  onSurface = FambaSlateDark,
  surfaceVariant = Color(0xFFE2E8F0),
  onSurfaceVariant = FambaSlateMid,
  error = FambaCrimson,
  onError = Color.White,
  errorContainer = FambaCrimsonLight,
  onErrorContainer = FambaCrimson,
)

@Composable
fun FambaConductorTheme(
  content: @Composable () -> Unit,
) {
  MaterialTheme(
    colorScheme = FambaLightColorScheme,
    typography = Typography,
    content = content,
  )
}
