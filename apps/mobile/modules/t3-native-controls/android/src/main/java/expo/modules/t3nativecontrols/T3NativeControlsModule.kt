package expo.modules.t3nativecontrols

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.text.format.DateFormat
import androidx.annotation.RequiresApi
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import ai.robo.account.client.ExpectedAuthenticator
import ai.robo.account.client.RoboAccountClient
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.net.URI

private const val ROBO_AUDIENCE = "https://t3.robo.ai"
private const val FIXTURE_PACKAGE = "com.t3tools.t3code.dev"
private const val FIXTURE_META = "t3code.fleet.fixture"
private const val FIXTURE_TOKEN = "fixture-operator-token-01"

private fun fixtureEnabled(context: Context): Boolean {
  if (context.packageName != FIXTURE_PACKAGE) return false
  val info = context.packageManager.getApplicationInfo(
    context.packageName,
    PackageManager.GET_META_DATA,
  )
  return info.metaData?.getBoolean(FIXTURE_META) == true
}

private fun fixturePrefs(context: Context): SharedPreferences {
  return context.getSharedPreferences("t3code.fleet.fixture", Context.MODE_PRIVATE)
}

private fun roboClient(context: Context): RoboAccountClient {
  check(!fixtureEnabled(context)) { "The fixture build does not use Robo Auth." }
  return RoboAccountClient(context, setOf(ROBO_AUDIENCE), ExpectedAuthenticator.ROBO_AUTH)
}

class T3NativeControlsModule : Module() {
  private var filePreviewPromise: Promise? = null

  @Suppress("TooGenericExceptionCaught") // Clear the pending promise before rethrowing.
  override fun definition() = ModuleDefinition {
    Name("T3NativeControls")

    // React Native sets this once, at launch, from the system theme rather than the app's.
    // AccountManager.getAuthToken blocks, so this stays off the main queue.
    AsyncFunction("roboSignedIn") {
      val context = appContext.reactContext ?: error("The app is not active.")
      if (fixtureEnabled(context)) {
        return@AsyncFunction fixturePrefs(context).getBoolean("signedIn", false)
      }
      roboClient(context).accounts().isNotEmpty()
    }

    // AccountManager shows the Robo Auth sign-in on the current activity.
    AsyncFunction("roboSignIn") { promise: Promise ->
      val activity = appContext.currentActivity
      val context = appContext.reactContext
      if (activity == null || context == null) {
        promise.reject("E_UNAVAILABLE", "The app is not active.", null)
        return@AsyncFunction
      }
      if (fixtureEnabled(context)) {
        fixturePrefs(context).edit().putBoolean("signedIn", true).apply()
        promise.resolve()
        return@AsyncFunction
      }
      roboClient(context).signIn(activity) { result ->
        result.fold(
          onSuccess = { promise.resolve() },
          onFailure = { error ->
            promise.reject("E_ROBO_SIGN_IN", error.message ?: "Sign-in did not finish.", error)
          },
        )
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("roboAccountName") {
      val context = appContext.reactContext ?: error("The app is not active.")
      if (fixtureEnabled(context)) {
        return@AsyncFunction if (fixturePrefs(context).getBoolean("signedIn", false)) {
          "Fixture operator"
        } else {
          null
        }
      }
      roboClient(context).accounts().firstOrNull()?.name
    }

    AsyncFunction("roboAccessToken") {
      val context = appContext.reactContext ?: error("The app is not active.")
      if (fixtureEnabled(context)) {
        if (!fixturePrefs(context).getBoolean("signedIn", false)) {
          error("Sign in with the fixture authenticator.")
        }
        return@AsyncFunction FIXTURE_TOKEN
      }
      val client = roboClient(context)
      val account = client.accounts().firstOrNull() ?: error("Sign in with Robo Auth.")
      client.accessToken(account, ROBO_AUDIENCE)
    }

    // Removing the account does not delete this app's saved computers or conversations.
    AsyncFunction("roboSignOut") { promise: Promise ->
      val activity = appContext.currentActivity
      val context = appContext.reactContext
      if (activity == null || context == null) {
        promise.reject("E_UNAVAILABLE", "The app is not active.", null)
        return@AsyncFunction
      }
      if (fixtureEnabled(context)) {
        fixturePrefs(context).edit().putBoolean("signedIn", false).apply()
        promise.resolve()
        return@AsyncFunction
      }
      val account = roboClient(context).accounts().firstOrNull()
      if (account == null) {
        promise.resolve()
        return@AsyncFunction
      }
      val manager = android.accounts.AccountManager.get(context)
      @Suppress("DEPRECATION")
      manager.removeAccount(account, activity, { future ->
        val result = runCatching {
          val removed = future.result.getBoolean(android.accounts.AccountManager.KEY_BOOLEAN_RESULT)
          if (!removed) error("Sign-out did not finish.")
        }
        result.fold(
          onSuccess = { promise.resolve() },
          onFailure = { error ->
            promise.reject("E_ROBO_SIGN_OUT", error.message ?: "Sign-out did not finish.", error)
          },
        )
      }, null)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("setNavigationBarStyle") { light: Boolean ->
      // Below Android 10, React Native paints the navigation bar color itself.
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return@AsyncFunction
      val window = appContext.currentActivity?.window ?: return@AsyncFunction
      val controller = WindowCompat.getInsetsController(window, window.decorView)
      controller.isAppearanceLightNavigationBars = light
    }.runOnQueue(Queues.MAIN)

    Function("is24HourFormat") {
      val context = appContext.reactContext ?: error("The app is not active.")
      DateFormat.is24HourFormat(context)
    }

    AsyncFunction("generateDpopKey") { T3DpopKeys.generate() }

    AsyncFunction("dpopKeyMatches") { privateKey: ByteArray, publicKey: ByteArray ->
      T3DpopKeys.matches(privateKey, publicKey)
    }

    AsyncFunction("signDpop") { key: ByteArray, input: ByteArray -> T3DpopKeys.sign(key, input) }

    AsyncFunction("openFile") { uri: String, mimeType: String, promise: Promise ->
      check(filePreviewPromise == null) { "A document viewer is already open." }
      val activity = appContext.currentActivity ?: error("The app is not active.")
      val file = File(URI(uri)).canonicalFile
      require(file.isFile) { "The file is no longer available." }
      val contentUri = FileProvider.getUriForFile(
        activity,
        "${activity.packageName}.FileSystemFileProvider",
        file
      )
      val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(contentUri, mimeType)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      filePreviewPromise = promise
      try {
        activity.startActivityForResult(intent, 7343)
      } catch (error: Exception) {
        filePreviewPromise = null
        throw error
      }
    }

    AsyncFunction("saveImageToLibrary") { uri: String, mimeType: String, name: String ->
      val context = appContext.reactContext ?: error("The app is not active.")
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        saveImageToPictures(context, Uri.parse(uri), mimeType, name)
      } else {
        error("Saving images needs Android 10 or later.")
      }
    }

    OnActivityResult { _, (requestCode) ->
      if (requestCode == 7343) {
        filePreviewPromise?.resolve(null)
        filePreviewPromise = null
      }
    }

    Function("getShowcasePairingUrl") {
      appContext.currentActivity?.intent?.getStringExtra("showcasePairingUrl")
    }

    Function("getShowcaseScene") {
      val storedScene = appContext.reactContext
        ?.filesDir
        ?.resolve("t3-showcase-scene")
        ?.takeIf { it.isFile }
        ?.readText()
        ?.trim()
        ?.takeIf { it.isNotEmpty() }
      storedScene ?: appContext.currentActivity?.intent?.getStringExtra("showcaseScene")
    }

    // The palette is fixed for the whole capture, so it only ever arrives as a
    // launch extra — unlike the scene, which the runner rewrites in place.
    Function("getShowcaseTheme") {
      appContext.currentActivity?.intent?.getStringExtra("showcaseTheme")
    }

    Function("prepareShowcaseCapture") {
      // Android app data is cleared by the host runner before launch.
    }

    Function("markShowcaseReady") { scene: String ->
      appContext.reactContext
        ?.filesDir
        ?.resolve("t3-showcase-ready")
        ?.writeText(scene)
    }
  }
}

// Android 10+ lets apps add their own media without a storage permission.
@RequiresApi(Build.VERSION_CODES.Q)
private fun saveImageToPictures(context: Context, source: Uri, mimeType: String, name: String) {
  val resolver = context.contentResolver
  val values = ContentValues().apply {
    put(MediaStore.Images.Media.DISPLAY_NAME, name)
    put(MediaStore.Images.Media.MIME_TYPE, mimeType)
    put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/T3 Code")
    put(MediaStore.Images.Media.IS_PENDING, 1)
  }
  val target = resolver.insert(
    MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY),
    values
  ) ?: error("Could not create the image in Pictures.")
  runCatching {
    val input = resolver.openInputStream(source) ?: error("The image is no longer available.")
    input.use { from ->
      val output = resolver.openOutputStream(target) ?: error("Could not write the image.")
      output.use { from.copyTo(it) }
    }
    resolver.update(
      target,
      ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) },
      null,
      null
    )
  }.onFailure { resolver.delete(target, null, null) }.getOrThrow()
}
