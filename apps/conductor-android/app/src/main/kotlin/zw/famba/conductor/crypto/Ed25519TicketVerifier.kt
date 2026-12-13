package zw.famba.conductor.crypto

import kotlinx.serialization.json.Json
import net.i2p.crypto.eddsa.EdDSAEngine
import net.i2p.crypto.eddsa.EdDSAPublicKey
import net.i2p.crypto.eddsa.spec.EdDSANamedCurveTable
import net.i2p.crypto.eddsa.spec.EdDSAPublicKeySpec
import zw.famba.conductor.data.FmbQrPayload
import zw.famba.conductor.data.VerificationKeyDto
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.Base64

data class Ed25519VerificationResult(
  val valid: Boolean,
  val payload: FmbQrPayload? = null,
  val reason: String? = null,
)

/**
 * Pure-Java RFC 8032 Ed25519 ticket verifier (130 KB footprint) compatible with
 * Android API 26+ and JVM unit tests.
 *
 * Matches `apps/api/src/services/bus/ticketCrypto.ts`:
 *   token format:  FMB2.<base64url(JSON)>.<base64url(64-byte Ed25519 sig)>
 *   signing input: UTF-8 bytes of "FMB2.<base64url(JSON)>"
 */
object Ed25519TicketVerifier {

  private val json = Json { ignoreUnknownKeys = true }
  private val ed25519Spec = EdDSANamedCurveTable.getByName(EdDSANamedCurveTable.ED_25519)

  fun verifyToken(
    rawToken: String,
    verificationKey: VerificationKeyDto?,
  ): Ed25519VerificationResult {
    val trimmed = rawToken.trim()
    if (trimmed.isEmpty()) {
      return Ed25519VerificationResult(false, reason = "Empty ticket code.")
    }

    val parts = trimmed.split('.')
    if (parts.size != 3 || parts[0] != "FMB2") {
      return Ed25519VerificationResult(false, reason = "Unrecognized ticket signature format.")
    }

    val rawPublicKeyBytes = extractRawEd25519PublicKey(verificationKey)
      ?: return Ed25519VerificationResult(
        false,
        reason = "Offline verification key is not cached for this trip yet. Connect briefly to sync the trip manifest.",
      )

    val encodedPayload = parts[1]
    val encodedSignature = parts[2]

    return try {
      val sigBytes = decodeBase64Url(encodedSignature)
      if (sigBytes.size != 64) {
        return Ed25519VerificationResult(false, reason = "Invalid ticket signature.")
      }

      val signingInput = "FMB2.$encodedPayload".toByteArray(StandardCharsets.UTF_8)
      val pubKey = EdDSAPublicKey(EdDSAPublicKeySpec(rawPublicKeyBytes, ed25519Spec))
      val engine = EdDSAEngine(MessageDigest.getInstance(ed25519Spec.hashAlgorithm))
      engine.initVerify(pubKey)
      engine.update(signingInput)

      if (!engine.verify(sigBytes)) {
        return Ed25519VerificationResult(false, reason = "Invalid or tampered ticket QR code.")
      }

      val payloadJson = String(decodeBase64Url(encodedPayload), StandardCharsets.UTF_8)
      val payload = json.decodeFromString(FmbQrPayload.serializer(), payloadJson)

      if (payload.t.isBlank() || payload.tr.isBlank() || payload.c.isBlank()) {
        return Ed25519VerificationResult(false, reason = "Incomplete ticket data.")
      }

      Ed25519VerificationResult(valid = true, payload = payload)
    } catch (_: Exception) {
      Ed25519VerificationResult(false, reason = "Corrupted or unreadable ticket QR code.")
    }
  }

  /**
   * Extracts the 32-byte raw Ed25519 public key from either `publicKeyRawBase64Url`
   * or an X.509 SPKI PEM (`publicKeyPem`).
   */
  fun extractRawEd25519PublicKey(key: VerificationKeyDto?): ByteArray? {
    if (key == null) return null

    if (key.publicKeyRawBase64Url.isNotBlank()) {
      val raw = runCatching { decodeBase64Url(key.publicKeyRawBase64Url.trim()) }.getOrNull()
      if (raw != null && raw.size == 32) return raw
    }

    if (key.publicKeyPem.isNotBlank()) {
      val body = key.publicKeyPem
        .replace("-----BEGIN PUBLIC KEY-----", "")
        .replace("-----END PUBLIC KEY-----", "")
        .replace("\\s".toRegex(), "")
      val spkiDer = runCatching { Base64.getDecoder().decode(body) }.getOrNull()
      if (spkiDer != null && spkiDer.size >= 32) {
        return spkiDer.copyOfRange(spkiDer.size - 32, spkiDer.size)
      }
    }

    return null
  }

  private fun decodeBase64Url(value: String): ByteArray {
    return Base64.getUrlDecoder().decode(value)
  }
}
