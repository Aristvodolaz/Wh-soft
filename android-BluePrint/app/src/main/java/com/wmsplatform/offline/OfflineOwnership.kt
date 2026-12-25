package com.wmsplatform.offline

import com.wmsplatform.data.AuthSession
import com.wmsplatform.data.SessionExpiredException
import com.wmsplatform.data.SessionManager
import com.wmsplatform.data.SessionStorage

/** Tenant, base URL and email together name one account on this device. */
fun ownerKey(session: AuthSession): String = listOf(
    session.baseUrl.trim().trimEnd('/').lowercase(),
    session.tenantSlug.trim().lowercase(),
    session.email.trim().lowercase(),
).joinToString("|")

class OfflineAccountConflict(message: String) : Exception(message)

/** Sync calls go out only under the account the queued rows belong to. */
class SessionAuth(
    private val sessionManager: SessionManager,
    private val sessions: SessionStorage,
    private val store: LocalStore,
) : AuthorizedCall {
    override suspend fun <T> run(block: suspend (baseUrl: String, accessToken: String) -> T): T =
        sessionManager.withValidSession { baseUrl, token ->
            val owner = store.owner()
            // A kill between saving a new login and claiming the data must not send another account's queue.
            if (owner != null && sessions.loadSession()?.let(::ownerKey) != owner) {
                throw SessionExpiredException("Войдите под учётной записью, чьи действия сохранены на устройстве")
            }
            block(baseUrl, token)
        }
}

/**
 * Binds the device's offline data to one account. Another account never sees cached tasks, and
 * never sends queued operations under its own token.
 */
object OfflineOwnership {
    /**
     * First sign-in on the device keeps what is queued. A different account clears the task cache
     * and the cursor, but only when nothing of the previous account is still waiting or refused.
     */
    fun claim(store: LocalStore, owner: String) {
        store.transaction {
            val current = store.owner()
            when {
                current == owner -> Unit
                current == null -> store.setOwner(owner)
                else -> {
                    val counts = store.counts()
                    if (counts.pending > 0 || counts.rejected > 0) {
                        throw OfflineAccountConflict(
                            "На устройстве есть несохранённые действия предыдущего пользователя. " +
                                "Дождитесь связи для отправки или передайте их руководителю.",
                        )
                    }
                    store.clearCache()
                    store.setOwner(owner)
                }
            }
        }
    }
}
