package zw.famba.conductor.ui

import android.util.Log
import androidx.annotation.OptIn
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import zw.famba.conductor.ui.theme.FambaEmeraldBright
import zw.famba.conductor.ui.theme.FambaSlateDark
import java.util.concurrent.Executors

@OptIn(ExperimentalGetImage::class)
@Composable
fun CameraQrScannerView(
  isPaused: Boolean,
  onQrScanned: (String) -> Unit,
  modifier: Modifier = Modifier,
  topOverlay: @Composable BoxScope.() -> Unit = {},
) {
  val lifecycleOwner = LocalLifecycleOwner.current
  val latestPaused by rememberUpdatedState(isPaused)
  val latestOnScan by rememberUpdatedState(onQrScanned)

  var camera by remember { mutableStateOf<Camera?>(null) }
  var torchEnabled by remember { mutableStateOf(false) }
  var lastCode by remember { mutableStateOf<String?>(null) }
  var lastScanTimeMs by remember { mutableLongStateOf(0L) }

  val analysisExecutor = remember { Executors.newSingleThreadExecutor() }
  val barcodeScanner = remember {
    val options = BarcodeScannerOptions.Builder()
      .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
      .build()
    BarcodeScanning.getClient(options)
  }

  DisposableEffect(Unit) {
    onDispose {
      runCatching { barcodeScanner.close() }
      analysisExecutor.shutdown()
    }
  }

  LaunchedEffect(camera, torchEnabled) {
    val cam = camera ?: return@LaunchedEffect
    if (cam.cameraInfo.hasFlashUnit()) {
      cam.cameraControl.enableTorch(torchEnabled)
    }
  }

  // Edge-to-edge full-bleed viewfinder (no outer rounded box margins)
  Box(
    modifier = modifier.background(FambaSlateDark),
  ) {
    AndroidView(
      factory = { ctx ->
        val previewView = PreviewView(ctx).apply {
          scaleType = PreviewView.ScaleType.FILL_CENTER
        }
        val providerFuture = ProcessCameraProvider.getInstance(ctx)
        providerFuture.addListener(
          {
            runCatching {
              val cameraProvider = providerFuture.get()
              val preview = Preview.Builder().build().also {
                it.surfaceProvider = previewView.surfaceProvider
              }
              val imageAnalysis = ImageAnalysis.Builder()
                .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                .build()

              imageAnalysis.setAnalyzer(analysisExecutor) { imageProxy ->
                val mediaImage = imageProxy.image
                if (mediaImage == null || latestPaused) {
                  imageProxy.close()
                  return@setAnalyzer
                }

                val inputImage = InputImage.fromMediaImage(mediaImage, imageProxy.imageInfo.rotationDegrees)
                barcodeScanner.process(inputImage)
                  .addOnSuccessListener { barcodes ->
                    val raw = barcodes.firstOrNull()?.rawValue?.trim()
                    if (!raw.isNullOrBlank()) {
                      val now = System.currentTimeMillis()
                      val isSameRecent = raw == lastCode && (now - lastScanTimeMs) < 2500L
                      if (!isSameRecent) {
                        lastCode = raw
                        lastScanTimeMs = now
                        ContextCompat.getMainExecutor(ctx).execute {
                          latestOnScan(raw)
                        }
                      }
                    }
                  }
                  .addOnCompleteListener {
                    imageProxy.close()
                  }
              }

              cameraProvider.unbindAll()
              camera = cameraProvider.bindToLifecycle(
                lifecycleOwner,
                CameraSelector.DEFAULT_BACK_CAMERA,
                preview,
                imageAnalysis,
              )
            }.onFailure { err ->
              Log.e("FambaScanner", "Failed to start CameraX", err)
            }
          },
          ContextCompat.getMainExecutor(ctx),
        )
        previewView
      },
      modifier = Modifier.fillMaxSize(),
    )

    // Crisp Emerald Targeting Reticle Overlay
    Canvas(modifier = Modifier.fillMaxSize()) {
      val boxSize = size.minDimension * 0.62f
      val left = (size.width - boxSize) / 2f
      val top = (size.height - boxSize) / 2f
      val corner = 34.dp.toPx()
      val stroke = 4.5.dp.toPx()
      val frameColor = if (isPaused) Color.White.copy(alpha = 0.4f) else FambaEmeraldBright

      // Top-left
      drawLine(frameColor, Offset(left, top), Offset(left + corner, top), stroke, StrokeCap.Round)
      drawLine(frameColor, Offset(left, top), Offset(left, top + corner), stroke, StrokeCap.Round)
      // Top-right
      drawLine(frameColor, Offset(left + boxSize, top), Offset(left + boxSize - corner, top), stroke, StrokeCap.Round)
      drawLine(frameColor, Offset(left + boxSize, top), Offset(left + boxSize, top + corner), stroke, StrokeCap.Round)
      // Bottom-left
      drawLine(frameColor, Offset(left, top + boxSize), Offset(left + corner, top + boxSize), stroke, StrokeCap.Round)
      drawLine(frameColor, Offset(left, top + boxSize), Offset(left, top + boxSize - corner), stroke, StrokeCap.Round)
      // Bottom-right
      drawLine(frameColor, Offset(left + boxSize, top + boxSize), Offset(left + boxSize - corner, top + boxSize), stroke, StrokeCap.Round)
      drawLine(frameColor, Offset(left + boxSize, top + boxSize), Offset(left + boxSize, top + boxSize - corner), stroke, StrokeCap.Round)
    }

    // Floating top overlay (e.g. boarding stop pills)
    topOverlay()

    // Bottom HUD row: subtle guidance pill + flashlight toggle pill at bottom-right
    Box(
      modifier = Modifier
        .align(Alignment.BottomStart)
        .padding(14.dp)
        .clip(RoundedCornerShape(999.dp))
        .background(Color.Black.copy(alpha = 0.60f))
        .padding(horizontal = 12.dp, vertical = 7.dp),
    ) {
      Text(
        text = if (isPaused) "Scanner paused" else "Align passenger QR inside frame",
        style = MaterialTheme.typography.bodySmall,
        color = Color.White,
        maxLines = 1,
        softWrap = false,
      )
    }

    Box(
      modifier = Modifier
        .align(Alignment.BottomEnd)
        .padding(14.dp)
        .clip(RoundedCornerShape(999.dp))
        .background(if (torchEnabled) FambaEmeraldBright else Color.Black.copy(alpha = 0.68f))
        .clickable { torchEnabled = !torchEnabled }
        .padding(horizontal = 14.dp, vertical = 8.dp),
    ) {
      Text(
        text = if (torchEnabled) "Light: ON" else "Light: OFF",
        style = MaterialTheme.typography.labelMedium,
        color = Color.White,
        maxLines = 1,
        softWrap = false,
      )
    }
  }
}
