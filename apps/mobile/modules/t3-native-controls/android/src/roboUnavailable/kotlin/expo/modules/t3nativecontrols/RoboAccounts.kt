package expo.modules.t3nativecontrols

import android.app.Activity
import android.content.Context

/** The installation's Robo client settings, from its bootstrap. */
data class RoboConfig(val issuer: String, val clientId: String, val audience: String)

/** Built without the Robo account client library: the Robo owner identity is unavailable. */
object RoboAccounts {
  const val AVAILABLE = false

  fun signedIn(context: Context, config: RoboConfig): Boolean = false

  fun accountName(context: Context, config: RoboConfig): String? = null

  fun accessToken(context: Context, config: RoboConfig): String =
    error("This build does not include Robo sign-in.")

  fun signIn(activity: Activity, config: RoboConfig, done: (Result<Unit>) -> Unit) {
    done(Result.failure(IllegalStateException("This build does not include Robo sign-in.")))
  }

  fun signOut(activity: Activity, config: RoboConfig, done: (Result<Unit>) -> Unit) {
    done(Result.success(Unit))
  }
}
