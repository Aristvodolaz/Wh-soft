package com.wmsplatform.data

import com.wmsplatform.api.ApiException
import com.wmsplatform.api.TokenPayload
import com.wmsplatform.api.WmsApi
import com.wmsplatform.api.normalizeBaseUrl
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.Locale

/** Thrown when the session cannot be refreshed or was revoked on the server. */
class SessionExpiredException(message: String) : Exception(message)

/** Outcome of a user logout attempt, separating server revocation from local cleanup. */
data class LogoutResult(
    val serverRevoked: Boolean,
    val warning: String? = null,
)

/**
 * Coordinates mobile PIN/password authentication, role verification, proactive and reactive
 * token refresh (serialized via Mutex), and server-backed logout.
 */
class SessionManager(
    private val api: WmsApi,
    private val storage: SessionStorage,
    private val clockMs: () -> Long = { System.currentTimeMillis() },
    private val refreshLeewayMs: Long = DEFAULT_REFRESH_LEEWAY_MS,
) {
    private val refreshMutex = Mutex()

    /** Signs in a warehouse worker via POST /auth/mobile-pin and enforces WORKER role. */
    fun loginWithPin(
        baseUrl: String,
        tenantSlug: String,
        email: String,
        pin: String,
    ): AuthSession {
        val normalizedUrl = normalizeBaseUrl(baseUrl)
        val normalizedTenant = tenantSlug.trim()
        val normalizedEmail = email.trim().lowercase(Locale.ROOT)

        val tokens = api.loginWithPin(normalizedUrl, normalizedEmail, pin.trim(), normalizedTenant)
        if (tokens.role != ROLE_WORKER) {
            tryRevoke(normalizedUrl, tokens.accessToken)
            throw ApiException("Вход по PIN доступен только для роли WORKER", HTTP_FORBIDDEN)
        }

        val session = toSession(normalizedUrl, normalizedTenant, normalizedEmail, tokens)
        storage.saveSession(session)
        return session
    }

    /** Signs in via POST /auth/login and stores access + refresh session. */
    fun loginWithPassword(
        baseUrl: String,
        tenantSlug: String,
        email: String,
        password: String,
    ): AuthSession {
        val normalizedUrl = normalizeBaseUrl(baseUrl)
        val normalizedTenant = tenantSlug.trim()
        val normalizedEmail = email.trim().lowercase(Locale.ROOT)
        if (normalizedTenant.isEmpty()) {
            throw ApiException("Укажите организацию")
        }
        if (normalizedEmail.isEmpty() || !normalizedEmail.contains("@")) {
            throw ApiException("Укажите корректный email")
        }

        val tokens = api.login(normalizedUrl, normalizedEmail, password, normalizedTenant)
        val session = toSession(normalizedUrl, normalizedTenant, normalizedEmail, tokens)
        storage.saveSession(session)
        return session
    }

    /**
     * Executes an authenticated API call with automatic proactive refresh (near expiry)
     * and single reactive refresh + retry when the server returns 401.
     */
    suspend fun <T> withValidSession(block: suspend (baseUrl: String, accessToken: String) -> T): T {
        val current = storage.loadSession()
            ?: throw SessionExpiredException(EXPIRED_MESSAGE)

        val active = if (shouldProactivelyRefresh(current)) {
            refreshSessionLocked(current)
        } else {
            current
        }

        return try {
            block(active.baseUrl, active.accessToken)
        } catch (err: ApiException) {
            if (err.statusCode != HTTP_UNAUTHORIZED) {
                throw err
            }
            if (active.refreshToken.isBlank()) {
                storage.clearSession()
                throw SessionExpiredException(EXPIRED_MESSAGE)
            }

            val refreshed = refreshSessionLocked(active)
            try {
                block(refreshed.baseUrl, refreshed.accessToken)
            } catch (retryErr: ApiException) {
                if (retryErr.statusCode == HTTP_UNAUTHORIZED) {
                    storage.clearSession()
                    throw SessionExpiredException(EXPIRED_MESSAGE)
                }
                throw retryErr
            }
        }
    }

    /** Calls POST /auth/logout best-effort and always clears local tokens. */
    fun logout(): LogoutResult {
        val current = storage.loadSession()
        return try {
            if (current == null) {
                LogoutResult(serverRevoked = true)
            } else {
                api.logout(current.baseUrl, current.accessToken)
                LogoutResult(serverRevoked = true)
            }
        } catch (err: Exception) {
            LogoutResult(
                serverRevoked = false,
                warning = "Локальная сессия очищена, но сервер недоступен: ${err.message ?: "ошибка сети"}",
            )
        } finally {
            storage.clearSession()
        }
    }

    private suspend fun refreshSessionLocked(expectedSession: AuthSession): AuthSession {
        return refreshMutex.withLock {
            val latest = storage.loadSession()
                ?: throw SessionExpiredException(EXPIRED_MESSAGE)

            // Another concurrent coroutine already rotated the tokens while we waited for the lock.
            if (latest.accessToken != expectedSession.accessToken && !shouldProactivelyRefresh(latest)) {
                return@withLock latest
            }

            if (latest.refreshToken.isBlank()) {
                storage.clearSession()
                throw SessionExpiredException(EXPIRED_MESSAGE)
            }

            try {
                val refreshedTokens = api.refresh(latest.baseUrl, latest.refreshToken)
                val updated = toSession(
                    baseUrl = latest.baseUrl,
                    tenantSlug = latest.tenantSlug,
                    email = latest.email,
                    tokens = refreshedTokens,
                )
                storage.saveSession(updated)
                updated
            } catch (err: ApiException) {
                if (err.statusCode == HTTP_UNAUTHORIZED || err.statusCode == HTTP_FORBIDDEN) {
                    storage.clearSession()
                    throw SessionExpiredException(EXPIRED_MESSAGE)
                }
                throw err
            }
        }
    }

    private fun shouldProactivelyRefresh(session: AuthSession): Boolean {
        if (session.refreshToken.isBlank() || session.expiresAtEpochMs <= 0L) return false
        return clockMs() + refreshLeewayMs >= session.expiresAtEpochMs
    }

    private fun toSession(
        baseUrl: String,
        tenantSlug: String,
        email: String,
        tokens: TokenPayload,
    ): AuthSession {
        val ttlSeconds = tokens.expiresIn.coerceAtLeast(1).toLong()
        return AuthSession(
            baseUrl = baseUrl,
            tenantSlug = tenantSlug,
            email = email,
            accessToken = tokens.accessToken,
            refreshToken = tokens.refreshToken,
            role = tokens.role,
            expiresAtEpochMs = clockMs() + ttlSeconds * 1000L,
        )
    }

    private fun tryRevoke(baseUrl: String, accessToken: String) {
        try {
            api.logout(baseUrl, accessToken)
        } catch (_: Exception) {
            // Best-effort cleanup when role check fails client-side.
        }
    }

    private companion object {
        const val DEFAULT_REFRESH_LEEWAY_MS = 30_000L
        const val ROLE_WORKER = "WORKER"
        const val HTTP_UNAUTHORIZED = 401
        const val HTTP_FORBIDDEN = 403
        const val EXPIRED_MESSAGE = "Сессия истекла или отозвана. Войдите снова"
    }
}
