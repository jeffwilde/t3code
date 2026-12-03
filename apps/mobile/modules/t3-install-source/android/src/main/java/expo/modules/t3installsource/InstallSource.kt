package expo.modules.t3installsource

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import java.io.IOException

/** How this app reached the device, and the hand-off to the app that installed it. */
object InstallSource {
  /** Shipped by an installation inside the package, so the app cannot rewrite it. */
  const val BOOTSTRAP_ASSET = "fleet-bootstrap.json"
  private const val BOOTSTRAP_MAX_BYTES = 65_536

  data class Evidence(
    val packageName: String,
    val versionName: String?,
    val versionCode: Long,
    val installingPackageName: String?,
    val initiatingPackageName: String?,
  )

  fun evidence(context: Context): Evidence {
    val packageManager = context.packageManager
    val packageName = context.packageName
    val info = packageInfo(packageManager, packageName)
    val installers = installers(packageManager, packageName)
    return Evidence(
      packageName = packageName,
      versionName = info?.versionName,
      versionCode = info?.let(::versionCode) ?: 0L,
      installingPackageName = installers.first,
      initiatingPackageName = installers.second,
    )
  }

  /** The bundled bootstrap text, or null when the package carries none or it is too large. */
  fun bootstrap(context: Context): String? =
    try {
      context.assets.open(BOOTSTRAP_ASSET).use { stream ->
        val buffer = ByteArray(BOOTSTRAP_MAX_BYTES + 1)
        var total = 0
        while (total < buffer.size) {
          val read = stream.read(buffer, total, buffer.size - total)
          if (read < 0) break
          total += read
        }
        if (total > BOOTSTRAP_MAX_BYTES) null else String(buffer, 0, total, Charsets.UTF_8)
      }
    } catch (_: IOException) {
      null
    }

  /**
   * Opens this app's page in the app that installed it, else that app's own start screen.
   * Only the recorded installer is ever opened, so the caller cannot name another package.
   */
  fun openInstallerUpdate(context: Context): Boolean {
    val installer = installers(context.packageManager, context.packageName).first ?: return false
    val details =
      Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=${context.packageName}"))
        .setPackage(installer)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    if (start(context, details)) return true
    val launch = context.packageManager.getLaunchIntentForPackage(installer) ?: return false
    return start(context, launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
  }

  private fun start(context: Context, intent: Intent): Boolean =
    try {
      context.startActivity(intent)
      true
    } catch (_: ActivityNotFoundException) {
      false
    } catch (_: SecurityException) {
      false
    }

  private fun installers(
    packageManager: PackageManager,
    packageName: String,
  ): Pair<String?, String?> =
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val source = packageManager.getInstallSourceInfo(packageName)
        source.installingPackageName to source.initiatingPackageName
      } else {
        @Suppress("DEPRECATION")
        packageManager.getInstallerPackageName(packageName) to null
      }
    } catch (_: PackageManager.NameNotFoundException) {
      null to null
    } catch (_: IllegalArgumentException) {
      null to null
    }

  private fun packageInfo(packageManager: PackageManager, packageName: String): PackageInfo? =
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        packageManager.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0))
      } else {
        @Suppress("DEPRECATION")
        packageManager.getPackageInfo(packageName, 0)
      }
    } catch (_: PackageManager.NameNotFoundException) {
      null
    }

  private fun versionCode(info: PackageInfo): Long =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      info.longVersionCode
    } else {
      @Suppress("DEPRECATION")
      info.versionCode.toLong()
    }
}
