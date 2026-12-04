package expo.modules.t3nativecontrols

import ai.robo.account.client.AccessRefused
import ai.robo.account.client.AccountUnavailable
import ai.robo.account.client.AuthenticatorNotTrusted
import ai.robo.account.client.ExpectedAuthenticator
import ai.robo.account.client.RoboAccountClient
import ai.robo.account.client.RoboSignIn
import ai.robo.account.client.RoboWebLogin
import ai.robo.account.client.SignInRequired
import ai.robo.account.client.WebLoginConfig
import android.accounts.AccountManager
import android.app.Activity
import android.content.Context
import android.net.Uri
import android.os.Build
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketTimeoutException
import kotlin.concurrent.thread

/** The installation's Robo client settings, from its bootstrap. */
data class RoboConfig(val issuer: String, val clientId: String, val audience: String)

/**
 * The Robo owner-identity adapter. With the Robo Auth app installed, it holds the account and this
 * app asks it for a token. Without it, this app signs in through the browser itself and keeps the
 * session ([RoboSignIn]'s web login). Either way the app gets a token for the bootstrap's audience.
 */
object RoboAccounts {
  // The web login is compiled in with the client library, so Robo sign-in always has a way in.
  const val AVAILABLE = true

  // The bootstrap's client is registered for loopback redirects on this path, on any port.
  private const val CALLBACK_PATH = "/native/t3"
  private const val SIGN_IN_TIMEOUT_MS = 10 * 60_000

  private fun webLogin(config: RoboConfig, redirectUri: String) =
    WebLoginConfig(config.issuer, config.clientId, redirectUri, config.audience)

  private fun session(context: Context, config: RoboConfig, redirectUri: String = "http://127.0.0.1$CALLBACK_PATH") =
    RoboSignIn(context, config.audience, webLogin(config, redirectUri), ExpectedAuthenticator.ROBO_AUTH)

  private fun shared(context: Context, config: RoboConfig) =
    RoboAccountClient(context, setOf(config.audience), ExpectedAuthenticator.ROBO_AUTH)

  fun signedIn(context: Context, config: RoboConfig): Boolean = session(context, config).signedIn()

  // The web login keeps no account name this app can show.
  fun accountName(context: Context, config: RoboConfig): String? =
    if (session(context, config).mode() == RoboSignIn.Mode.ROBO_AUTH) {
      shared(context, config).accounts().firstOrNull()?.name
    } else {
      null
    }

  // Blocks on AccountManager or the issuer; call off the main thread.
  fun accessToken(context: Context, config: RoboConfig): String =
    try {
      session(context, config).accessToken()
    } catch (error: Exception) {
      throw IllegalStateException(reason(error), error)
    }

  fun signIn(activity: Activity, config: RoboConfig, done: (Result<Unit>) -> Unit) {
    val robo = session(activity, config)
    if (robo.mode() == RoboSignIn.Mode.ROBO_AUTH) {
      robo.signIn(activity) { result -> done(result.map { }.recoverCatching { throw IllegalStateException(reason(it), it) }) }
      return
    }
    WebSignIn.start(activity, config, done)
  }

  // Removing the account does not delete this app's saved hosts or conversations.
  fun signOut(activity: Activity, config: RoboConfig, done: (Result<Unit>) -> Unit) {
    val robo = session(activity, config)
    if (robo.mode() == RoboSignIn.Mode.WEB) {
      thread(name = "robo-sign-out") { done(runCatching { robo.signOut() }) }
      return
    }
    val account = shared(activity, config).accounts().firstOrNull()
    if (account == null) {
      done(Result.success(Unit))
      return
    }
    @Suppress("DEPRECATION")
    AccountManager.get(activity).removeAccount(account, activity, { future ->
      done(
        runCatching {
          val removed = future.result.getBoolean(AccountManager.KEY_BOOLEAN_RESULT)
          if (!removed) error("Robo Auth did not remove the account.")
        },
      )
    }, null)
  }

  /** What went wrong, in words a person can act on. */
  fun reason(error: Throwable): String =
    when (error) {
      is AuthenticatorNotTrusted -> "Robo Auth on this device is not the trusted app. Update or reinstall it."
      is SignInRequired -> "You are not signed in to Robo."
      is AccountUnavailable -> "Robo sign-in is unreachable. Check your connection and try again."
      is AccessRefused ->
        when (val message = error.message.orEmpty()) {
          "provider:access_denied", "Cancelled" -> "Sign-in was cancelled."
          "Sign-in expired" -> "Sign-in took too long. Try again."
          "state_mismatch", "No sign-in in progress" -> "A newer sign-in replaced this one."
          else -> "Robo refused the sign-in ($message)."
        }
      is android.accounts.OperationCanceledException -> "Sign-in was cancelled."
      is SocketTimeoutException -> "Sign-in took too long. Try again."
      is IOException -> error.message?.takeIf { it.isNotBlank() } ?: "Robo sign-in is unreachable."
      else -> error.message?.takeIf { it.isNotBlank() } ?: error.javaClass.simpleName
    }

  /**
   * The browser sign-in, for a device without Robo Auth. The browser returns to a one-time
   * listener on 127.0.0.1, which hands the answer to the web login and then closes.
   */
  private object WebSignIn {
    private var listening: ServerSocket? = null

    fun start(activity: Activity, config: RoboConfig, done: (Result<Unit>) -> Unit) {
      val server =
        try {
          ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).apply { soTimeout = SIGN_IN_TIMEOUT_MS }
        } catch (error: IOException) {
          done(Result.failure(IllegalStateException("Could not start the sign-in on this device.", error)))
          return
        }
      val redirect = "http://127.0.0.1:${server.localPort}$CALLBACK_PATH"
      // The socket is bound, so the browser's answer waits in its backlog until the listener reads it.
      try {
        session(activity, config, redirect).signIn(activity, Build.MODEL)
      } catch (error: Exception) {
        server.close()
        done(Result.failure(IllegalStateException(reason(error), error)))
        return
      }
      synchronized(this) {
        listening?.close()
        listening = server
      }
      val app = activity.applicationContext
      val login = webLogin(config, redirect)
      thread(name = "robo-sign-in") {
        val result = runCatching { server.use { receive(it, app, login) } }
        val replaced = synchronized(this) { (listening !== server).also { if (!it) listening = null } }
        done(
          result.recoverCatching {
            throw IllegalStateException(
              if (replaced) "A newer sign-in replaced this one." else reason(it),
              it,
            )
          },
        )
      }
    }

    private fun receive(server: ServerSocket, app: Context, login: WebLoginConfig) {
      while (true) {
        val socket = server.accept()
        socket.use {
          val line = it.getInputStream().bufferedReader(Charsets.US_ASCII).readLine().orEmpty()
          val target = line.split(' ').getOrNull(1).orEmpty()
          if (!target.startsWith("$CALLBACK_PATH?")) {
            it.getOutputStream().write(response(404, page("Not found", "")))
            return@use
          }
          val outcome = runCatching {
            RoboWebLogin(app, login).complete(Uri.parse("http://127.0.0.1:${server.localPort}$target"))
          }
          val label = app.applicationInfo.loadLabel(app.packageManager).toString()
          it.getOutputStream().write(
            response(
              200,
              if (outcome.isSuccess) {
                page("Signed in", "You are signed in to Robo. Return to $label.", app.packageName, label)
              } else {
                page(
                  "Sign-in did not finish",
                  "${reason(outcome.exceptionOrNull()!!)} Go back to $label and sign in again.",
                  app.packageName,
                  label,
                )
              },
            ),
          )
          it.getOutputStream().flush()
          outcome.getOrThrow()
          return
        }
      }
    }

    private fun response(status: Int, body: String): ByteArray {
      val bytes = body.toByteArray(Charsets.UTF_8)
      val head =
        "HTTP/1.1 $status ${if (status == 200) "OK" else "Not Found"}\r\n" +
          "Content-Type: text/html; charset=utf-8\r\nContent-Length: ${bytes.size}\r\n" +
          "Cache-Control: no-store\r\nConnection: close\r\n\r\n"
      return head.toByteArray(Charsets.US_ASCII) + bytes
    }

    private fun escape(text: String) =
      text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")

    // The intent link opens this app again; browsers allow it from the person's tap.
    private fun page(title: String, detail: String, packageName: String? = null, label: String? = null): String {
      val back =
        if (packageName == null || label == null) {
          ""
        } else {
          "<p><a href=\"intent:#Intent;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;package=" +
            escape(packageName) + ";end\">Open " + escape(label) + "</a></p>"
        }
      return "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" " +
        "content=\"width=device-width,initial-scale=1\"><meta name=\"color-scheme\" content=\"light dark\">" +
        "<title>" + escape(title) + "</title><style>body{font:16px system-ui,sans-serif;margin:3rem 1.5rem;" +
        "text-align:center}a{display:inline-block;margin-top:1rem;padding:.75rem 1.5rem;border-radius:999px;" +
        "background:#2563eb;color:#fff;text-decoration:none;font-weight:600}</style></head><body><h1>" +
        escape(title) + "</h1><p>" + escape(detail) + "</p>" + back + "</body></html>"
    }
  }
}
