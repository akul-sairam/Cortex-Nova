package com.fieldtorecord.pdf

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.io.ByteArrayOutputStream
import java.security.KeyStore
import java.util.zip.Deflater
import java.util.zip.Inflater
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Hardware-backed Android Keystore AES-256-GCM encryption for local PII at rest,
 * plus zero-dependency zlib Deflater/Inflater helpers for air-gapped QR handoffs.
 */
object SecureKeystoreCrypto {
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val KEY_ALIAS = "cortex_nova_pii_key_v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val GCM_TAG_BITS = 128
    private const val ENVELOPE_PREFIX = "CNENC1:"
    private const val QR_ZLIB_PREFIX = "CNZ1:"

    @Synchronized
    private fun getOrCreateKey(context: Context): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = keyStore.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry
        if (existing != null) {
            return existing.secretKey
        }
        val keyGen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val specBuilder = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)

        val hasStrongBox = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
            context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)
        if (hasStrongBox) {
            specBuilder.setIsStrongBoxBacked(true)
        }
        return try {
            keyGen.init(specBuilder.build())
            keyGen.generateKey()
        } catch (_: Throwable) {
            // Fall back cleanly to TEE/standard Android Keystore if StrongBox rejects keygen.
            if (hasStrongBox) {
                specBuilder.setIsStrongBoxBacked(false)
            }
            keyGen.init(specBuilder.build())
            keyGen.generateKey()
        }
    }

    fun isStrongBoxAvailable(context: Context): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
            context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)

    fun encrypt(context: Context, plainText: String): String {
        val key = getOrCreateKey(context)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val iv = cipher.iv
        val cipherBytes = cipher.doFinal(plainText.toByteArray(Charsets.UTF_8))
        val ivB64 = Base64.encodeToString(iv, Base64.NO_WRAP)
        val ctB64 = Base64.encodeToString(cipherBytes, Base64.NO_WRAP)
        return "$ENVELOPE_PREFIX$ivB64:$ctB64"
    }

    fun decrypt(context: Context, envelope: String): String {
        if (!envelope.startsWith(ENVELOPE_PREFIX)) {
            return envelope
        }
        val body = envelope.removePrefix(ENVELOPE_PREFIX)
        val sep = body.indexOf(':')
        require(sep > 0) { "Malformed encrypted storage envelope" }
        val iv = Base64.decode(body.substring(0, sep), Base64.NO_WRAP)
        val ct = Base64.decode(body.substring(sep + 1), Base64.NO_WRAP)
        val key = getOrCreateKey(context)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
        val plain = cipher.doFinal(ct)
        return String(plain, Charsets.UTF_8)
    }

    fun compressQrPayload(rawJson: String): String {
        val input = rawJson.toByteArray(Charsets.UTF_8)
        val deflater = Deflater(Deflater.BEST_COMPRESSION)
        return try {
            deflater.setInput(input)
            deflater.finish()
            val out = ByteArrayOutputStream(input.size)
            val buf = ByteArray(1024)
            while (!deflater.finished()) {
                val count = deflater.deflate(buf)
                out.write(buf, 0, count)
            }
            QR_ZLIB_PREFIX + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
        } finally {
            deflater.end()
        }
    }

    fun decompressQrPayload(payload: String): String {
        if (!payload.startsWith(QR_ZLIB_PREFIX)) {
            return payload
        }
        val compressed = Base64.decode(payload.removePrefix(QR_ZLIB_PREFIX), Base64.NO_WRAP)
        val inflater = Inflater()
        return try {
            inflater.setInput(compressed)
            val out = ByteArrayOutputStream(compressed.size * 3)
            val buf = ByteArray(1024)
            var total = 0
            while (!inflater.finished()) {
                val count = inflater.inflate(buf)
                if (count == 0 && inflater.needsInput()) break
                total += count
                check(total <= 65_536) { "Compressed QR payload exceeded safety limit" }
                out.write(buf, 0, count)
            }
            out.toString(Charsets.UTF_8.name())
        } finally {
            inflater.end()
        }
    }
}
