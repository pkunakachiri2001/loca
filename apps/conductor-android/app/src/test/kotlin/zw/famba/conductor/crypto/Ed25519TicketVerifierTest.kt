package zw.famba.conductor.crypto

import net.i2p.crypto.eddsa.EdDSAEngine
import net.i2p.crypto.eddsa.EdDSAPrivateKey
import net.i2p.crypto.eddsa.spec.EdDSANamedCurveTable
import net.i2p.crypto.eddsa.spec.EdDSAPrivateKeySpec
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import zw.famba.conductor.data.VerificationKeyDto
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.Base64

class Ed25519TicketVerifierTest {

  private val spec = EdDSANamedCurveTable.getByName(EdDSANamedCurveTable.ED_25519)

  private fun deriveNodeCompatibleKeyPair(secret: String = "famba-bus-ticket-hmac-dev-secret-2026"): Pair<EdDSAPrivateKey, VerificationKeyDto> {
    val seed = MessageDigest.getInstance("SHA-256")
      .digest("famba-ed25519-v2:$secret".toByteArray(StandardCharsets.UTF_8))
    val privSpec = EdDSAPrivateKeySpec(seed, spec)
    val priv = EdDSAPrivateKey(privSpec)
    val pubRaw = privSpec.a.toByteArray() // 32-byte compressed Ed25519 public key
    val rawB64Url = Base64.getUrlEncoder().withoutPadding().encodeToString(pubRaw)

    val spkiPrefix = byteArrayOf(
      0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
    )
    val spkiDer = spkiPrefix + pubRaw
    val pem = "-----BEGIN PUBLIC KEY-----\n${Base64.getEncoder().encodeToString(spkiDer)}\n-----END PUBLIC KEY-----"

    return priv to VerificationKeyDto(
      algorithm = "Ed25519",
      tokenVersion = "FMB2",
      publicKeyPem = pem,
      publicKeyRawBase64Url = rawB64Url,
    )
  }

  private fun signFmb2Token(priv: EdDSAPrivateKey, jsonPayload: String): String {
    val encodedPayload = Base64.getUrlEncoder().withoutPadding()
      .encodeToString(jsonPayload.toByteArray(StandardCharsets.UTF_8))
    val signingInput = "FMB2.$encodedPayload".toByteArray(StandardCharsets.UTF_8)
    val engine = EdDSAEngine(MessageDigest.getInstance(spec.hashAlgorithm))
    engine.initSign(priv)
    engine.update(signingInput)
    val sig = Base64.getUrlEncoder().withoutPadding().encodeToString(engine.sign())
    return "FMB2.$encodedPayload.$sig"
  }

  @Test
  fun verifiesGenuineFmb2TokenWithRawPublicKeyAndPem() {
    val (priv, keyDto) = deriveNodeCompatibleKeyPair()
    val token = signFmb2Token(priv, """{"t":"tkt_100","tr":"trip_hre_byo","c":"FMB-7K29AP","o":0,"d":4}""")

    val resRaw = Ed25519TicketVerifier.verifyToken(token, keyDto.copy(publicKeyPem = ""))
    assertTrue("Expected valid token via raw key: ${resRaw.reason}", resRaw.valid)
    assertNotNull(resRaw.payload)
    assertEquals("tkt_100", resRaw.payload?.t)
    assertEquals("trip_hre_byo", resRaw.payload?.tr)
    assertEquals("FMB-7K29AP", resRaw.payload?.c)
    assertEquals(0, resRaw.payload?.o)
    assertEquals(4, resRaw.payload?.d)

    val resPem = Ed25519TicketVerifier.verifyToken(token, keyDto.copy(publicKeyRawBase64Url = ""))
    assertTrue("Expected valid token via SPKI PEM: ${resPem.reason}", resPem.valid)
    assertEquals("FMB-7K29AP", resPem.payload?.c)
  }

  @Test
  fun rejectsTamperedPayloadOrWrongKeyOrMalformedSignature() {
    val (priv, keyDto) = deriveNodeCompatibleKeyPair()
    val (_, otherKeyDto) = deriveNodeCompatibleKeyPair("different-attacker-secret")

    val validToken = signFmb2Token(priv, """{"t":"tkt_100","tr":"trip_hre_byo","c":"FMB-7K29AP","o":0,"d":1}""")
    val parts = validToken.split('.')

    val tamperedPayload = Base64.getUrlEncoder().withoutPadding()
      .encodeToString("""{"t":"tkt_100","tr":"trip_hre_byo","c":"FMB-7K29AP","o":0,"d":4}""".toByteArray(StandardCharsets.UTF_8))
    val tamperedToken = "FMB2.$tamperedPayload.${parts[2]}"

    assertFalse(Ed25519TicketVerifier.verifyToken(tamperedToken, keyDto).valid)
    assertFalse(Ed25519TicketVerifier.verifyToken(validToken, otherKeyDto).valid)
    assertFalse(Ed25519TicketVerifier.verifyToken("FMB2.${parts[1]}.AAAA", keyDto).valid)
    assertFalse(Ed25519TicketVerifier.verifyToken("FMB1.${parts[1]}.${parts[2]}", keyDto).valid)
    assertFalse(Ed25519TicketVerifier.verifyToken(validToken, null).valid)
  }
}
