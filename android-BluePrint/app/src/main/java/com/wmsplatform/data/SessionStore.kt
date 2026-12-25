package com.wmsplatform.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.wmsplatform.api.DEFAULT_API_BASE_URL
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Persisted mobile session state including rotated refresh token and expiry timestamp. */
data class AuthSession(
    val baseUrl: String,
    val tenantSlug: String,
    val email: String,
    val accessToken: String,
    val refreshToken: String,
    val role: String,
    val expiresAtEpochMs: Long,
)

/** Persistence abstraction so session lifecycle logic can be unit-tested without Android framework mocks. */
interface SessionStorage {
    fun baseUrl(): String
    fun lastTenantSlug(): String
    fun lastEmail(): String
    fun loadSession(): AuthSession?
    fun saveSession(session: AuthSession)
    fun clearSession()
    fun isDarkHighContrast(): Boolean = false
    fun setDarkHighContrast(enabled: Boolean) {}
}

/**
 * Stores mobile session state in SharedPreferences while encrypting access and refresh tokens
 * with an AES-256-GCM key managed by AndroidKeyStore.
 */
class SessionStore(context: Context) : SessionStorage {
    private val prefs = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    override fun baseUrl(): String =
        prefs.getString(KEY_BASE, DEFAULT_API_BASE_URL) ?: DEFAULT_API_BASE_URL

    override fun lastTenantSlug(): String = prefs.getString(KEY_TENANT, "").orEmpty()

    override fun lastEmail(): String = prefs.getString(KEY_EMAIL, "").orEmpty()

    override fun isDarkHighContrast(): Boolean = prefs.getBoolean(KEY_DARK_HIGH_CONTRAST, false)

    override fun setDarkHighContrast(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_DARK_HIGH_CONTRAST, enabled).apply()
    }

    fun accessToken(): String? = loadSession()?.accessToken

    fun role(): String = loadSession()?.role.orEmpty()

    override fun loadSession(): AuthSession? {
        val encryptedAccess = prefs.getString(KEY_TOKEN, null)?.takeIf { it.isNotBlank() } ?: return null
        val accessToken = decryptToken(encryptedAccess) ?: run {
            clearSession()
            return null
        }

        val encryptedRefresh = prefs.getString(KEY_REFRESH, null)?.takeIf { it.isNotBlank() }
        val refreshToken = if (encryptedRefresh != null) {
            decryptToken(encryptedRefresh) ?: run {
                clearSession()
                return null
            }
        } else {
            ""
        }

        return AuthSession(
            baseUrl = baseUrl(),
            tenantSlug = lastTenantSlug(),
            email = lastEmail(),
            accessToken = accessToken,
            refreshToken = refreshToken,
            role = prefs.getString(KEY_ROLE, "").orEmpty(),
            expiresAtEpochMs = prefs.getLong(KEY_EXPIRES_AT, 0L),
        )
    }

    override fun saveSession(session: AuthSession) {
        val encryptedAccess = encryptToken(session.accessToken)
        val encryptedRefresh = if (session.refreshToken.isNotBlank()) {
            encryptToken(session.refreshToken)
        } else {
            ""
        }

        prefs.edit()
            .putString(KEY_BASE, session.baseUrl)
            .putString(KEY_TENANT, session.tenantSlug)
            .putString(KEY_EMAIL, session.email)
            .putString(KEY_TOKEN, encryptedAccess)
            .putString(KEY_REFRESH, encryptedRefresh)
            .putString(KEY_ROLE, session.role)
            .putLong(KEY_EXPIRES_AT, session.expiresAtEpochMs)
            // commit, not apply: the server has already rotated the refresh token, the old one is dead.
            .commit()
    }

    /** Drops tokens, role and expiry while keeping API address, organization and worker email for re-login. */
    override fun clearSession() {
        prefs.edit()
            .remove(KEY_TOKEN)
            .remove(KEY_REFRESH)
            .remove(KEY_ROLE)
            .remove(KEY_EXPIRES_AT)
            .apply()
    }

    private fun encryptToken(plainText: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateAesKey())
        val encrypted = cipher.doFinal(plainText.toByteArray(StandardCharsets.UTF_8))
        val ivEncoded = Base64.encodeToString(cipher.iv, Base64.NO_WRAP)
        val cipherEncoded = Base64.encodeToString(encrypted, Base64.NO_WRAP)
        return "$ENC_PREFIX$ivEncoded:$cipherEncoded"
    }

    private fun decryptToken(stored: String): String? {
        if (!stored.startsWith(ENC_PREFIX)) {
            // Unencrypted legacy value from pre-KeyStore MVP cannot be trusted; force fresh login.
            return null
        }
        return try {
            val payload = stored.removePrefix(ENC_PREFIX)
            val separatorIndex = payload.indexOf(':')
            if (separatorIndex <= 0) return null
            val iv = Base64.decode(payload.substring(0, separatorIndex), Base64.NO_WRAP)
            val cipherBytes = Base64.decode(payload.substring(separatorIndex + 1), Base64.NO_WRAP)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateAesKey(), GCMParameterSpec(GCM_TAG_BITS, iv))
            String(cipher.doFinal(cipherBytes), StandardCharsets.UTF_8)
        } catch (_: Exception) {
            null
        }
    }

    private fun getOrCreateAesKey(): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = keyStore.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    private companion object {
        const val FILE = "wms_session"
        const val KEY_BASE = "base_url"
        const val KEY_TENANT = "tenant_slug"
        const val KEY_EMAIL = "worker_email"
        const val KEY_TOKEN = "access_token"
        const val KEY_REFRESH = "refresh_token"
        const val KEY_ROLE = "role"
        const val KEY_EXPIRES_AT = "expires_at_epoch_ms"
        const val KEY_DARK_HIGH_CONTRAST = "dark_high_contrast"

        const val ANDROID_KEYSTORE = "AndroidKeyStore"
        const val KEY_ALIAS = "wms_session_aes_key"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val GCM_TAG_BITS = 128
        const val ENC_PREFIX = "v1:"
    }
}
