package zw.famba.conductor.ui

import android.content.Context
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager

/**
 * Provides distinct audio chimes and haptic patterns so conductors can tell
 * immediately in noisy/bright ranks whether a boarding scan passed or failed.
 */
object FeedbackHelper {

  fun playScanFeedback(context: Context, isValid: Boolean) {
    playTone(isValid)
    vibrate(context, isValid)
  }

  private fun playTone(isValid: Boolean) {
    runCatching {
      val toneGen = ToneGenerator(AudioManager.STREAM_NOTIFICATION, 95)
      if (isValid) {
        toneGen.startTone(ToneGenerator.TONE_PROP_ACK, 160)
      } else {
        toneGen.startTone(ToneGenerator.TONE_SUP_ERROR, 380)
      }
      android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(
        { runCatching { toneGen.release() } },
        500L,
      )
    }
  }

  private fun vibrate(context: Context, isValid: Boolean) {
    runCatching {
      val vibrator: Vibrator? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val manager = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
        manager?.defaultVibrator
      } else {
        @Suppress("DEPRECATION")
        context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
      }

      if (vibrator == null || !vibrator.hasVibrator()) return

      if (isValid) {
        vibrator.vibrate(VibrationEffect.createOneShot(90L, VibrationEffect.DEFAULT_AMPLITUDE))
      } else {
        val timings = longArrayOf(0L, 140L, 80L, 220L)
        val amplitudes = intArrayOf(0, 255, 0, 255)
        vibrator.vibrate(VibrationEffect.createWaveform(timings, amplitudes, -1))
      }
    }
  }
}
