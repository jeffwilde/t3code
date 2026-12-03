package expo.modules.t3nativecontrols

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec

/**
 * This phone's owner approval key for fleet changes: a P-256 key the Android Keystore makes and
 * keeps (in secure hardware where the phone has it). Its private half never leaves the keystore;
 * the app gets the public point and signatures.
 */
internal object T3FleetApprovalKey {
  private const val PROVIDER = "AndroidKeyStore"
  private const val ALIAS = "t3code.fleet.owner-approval"

  private fun keyStore(): KeyStore = KeyStore.getInstance(PROVIDER).apply { load(null) }

  @Synchronized
  private fun entry(): KeyStore.PrivateKeyEntry {
    (keyStore().getEntry(ALIAS, null) as? KeyStore.PrivateKeyEntry)?.let { return it }
    KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, PROVIDER).run {
      initialize(
        KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
          .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
          .setDigests(KeyProperties.DIGEST_SHA256)
          .build(),
      )
      generateKeyPair()
    }
    return keyStore().getEntry(ALIAS, null) as KeyStore.PrivateKeyEntry
  }

  /** The 65-byte uncompressed public point; the key is made on first use. */
  fun publicKey(): ByteArray {
    val point = (entry().certificate.publicKey as ECPublicKey).w
    return byteArrayOf(0x04) + T3DpopKeys.scalar(point.affineX) + T3DpopKeys.scalar(point.affineY)
  }

  /** ES256 over the JWS signing input, as the raw `r‖s` pair JWS uses. */
  fun sign(signingInput: ByteArray): ByteArray {
    val der = Signature.getInstance("SHA256withECDSA").run {
      initSign(entry().privateKey)
      update(signingInput)
      sign()
    }
    return T3DpopKeys.rawSignature(der)
  }
}
