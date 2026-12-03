package expo.modules.t3nativecontrols

import ai.robo.account.client.ExpectedAuthenticator
import ai.robo.account.client.RoboAccountClient
import android.accounts.AccountManager
import android.app.Activity
import android.content.Context

/**
 * The Robo owner-identity adapter: the installed Robo Auth app holds the account, and this app asks
 * it for an access token for the one audience the installation's bootstrap names.
 */
object RoboAccounts {
  const val AVAILABLE = true

  private fun client(context: Context, audience: String): RoboAccountClient =
    RoboAccountClient(context, setOf(audience), ExpectedAuthenticator.ROBO_AUTH)

  fun signedIn(context: Context, audience: String): Boolean =
    client(context, audience).accounts().isNotEmpty()

  fun accountName(context: Context, audience: String): String? =
    client(context, audience).accounts().firstOrNull()?.name

  // Blocks on AccountManager; call off the main thread.
  fun accessToken(context: Context, audience: String): String {
    val client = client(context, audience)
    val account = client.accounts().firstOrNull() ?: error("Sign in with Robo Auth.")
    return client.accessToken(account, audience)
  }

  // AccountManager shows the Robo Auth sign-in on the current activity.
  fun signIn(activity: Activity, audience: String, done: (Result<Unit>) -> Unit) {
    client(activity, audience).signIn(activity) { result -> done(result.map { }) }
  }

  // Removing the account does not delete this app's saved hosts or conversations.
  fun signOut(activity: Activity, audience: String, done: (Result<Unit>) -> Unit) {
    val account = client(activity, audience).accounts().firstOrNull()
    if (account == null) {
      done(Result.success(Unit))
      return
    }
    @Suppress("DEPRECATION")
    AccountManager.get(activity).removeAccount(account, activity, { future ->
      done(
        runCatching {
          val removed = future.result.getBoolean(AccountManager.KEY_BOOLEAN_RESULT)
          if (!removed) error("Sign-out did not finish.")
        },
      )
    }, null)
  }
}
