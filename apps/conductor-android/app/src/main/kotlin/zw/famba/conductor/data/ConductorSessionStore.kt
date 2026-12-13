package zw.famba.conductor.data

import android.content.Context
import kotlinx.serialization.json.Json
import java.util.UUID

class ConductorSessionStore(context: Context) {
  private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  private val json = Json { ignoreUnknownKeys = true }

  fun getBaseUrl(): String {
    return prefs.getString(KEY_BASE_URL, DEFAULT_BASE_URL)?.trimEnd('/') ?: DEFAULT_BASE_URL
  }

  fun setBaseUrl(url: String) {
    val clean = url.trim().trimEnd('/').ifBlank { DEFAULT_BASE_URL }
    prefs.edit().putString(KEY_BASE_URL, clean).apply()
  }

  fun getAccessToken(): String? = prefs.getString(KEY_ACCESS_TOKEN, null)

  fun getUser(): AuthUser? {
    val raw = prefs.getString(KEY_USER_JSON, null) ?: return null
    return runCatching { json.decodeFromString(AuthUser.serializer(), raw) }.getOrNull()
  }

  fun saveSession(token: String, user: AuthUser) {
    prefs.edit()
      .putString(KEY_ACCESS_TOKEN, token)
      .putString(KEY_USER_JSON, json.encodeToString(AuthUser.serializer(), user))
      .apply()
  }

  fun clearSession() {
    prefs.edit()
      .remove(KEY_ACCESS_TOKEN)
      .remove(KEY_USER_JSON)
      .apply()
  }

  fun getOrCreateDeviceId(): String {
    val existing = prefs.getString(KEY_DEVICE_ID, null)
    if (!existing.isNullOrBlank()) return existing
    val created = "android-${UUID.randomUUID().toString().take(12)}"
    prefs.edit().putString(KEY_DEVICE_ID, created).apply()
    return created
  }

  companion object {
    private const val PREFS_NAME = "famba_conductor_session"
    private const val KEY_BASE_URL = "api_base_url"
    private const val KEY_ACCESS_TOKEN = "access_token"
    private const val KEY_USER_JSON = "auth_user"
    private const val KEY_DEVICE_ID = "device_id"

    // 10.0.2.2 reaches host machine localhost:5000 from Android Emulator;
    // conductors on physical phones set their operator/production URL in Settings.
    const val DEFAULT_BASE_URL = "http://10.0.2.2:5000"
  }
}
