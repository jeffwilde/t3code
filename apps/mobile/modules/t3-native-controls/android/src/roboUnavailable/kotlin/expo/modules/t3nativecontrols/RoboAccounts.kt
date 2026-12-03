package expo.modules.t3nativecontrols

import android.app.Activity
import android.content.Context

/** Built without the Robo account client library: the Robo owner identity is unavailable. */
object RoboAccounts {
  const val AVAILABLE = false

  fun signedIn(context: Context, audience: String): Boolean = false

  fun accountName(context: Context, audience: String): String? = null

  fun accessToken(context: Context, audience: String): String =
    error("This build does not include Robo sign-in.")

  fun signIn(activity: Activity, audience: String, done: (Result<Unit>) -> Unit) {
    done(Result.failure(IllegalStateException("This build does not include Robo sign-in.")))
  }

  fun signOut(activity: Activity, audience: String, done: (Result<Unit>) -> Unit) {
    done(Result.success(Unit))
  }
}
