package expo.modules.t3installsource

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class T3InstallSourceModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3InstallSource")

    Function("evidence") {
      val context = appContext.reactContext ?: return@Function null
      val evidence = InstallSource.evidence(context)
      mapOf(
        "packageName" to evidence.packageName,
        "versionName" to evidence.versionName,
        // A JS number holds every Android version code exactly.
        "versionCode" to evidence.versionCode.toDouble(),
        "installingPackageName" to evidence.installingPackageName,
        "initiatingPackageName" to evidence.initiatingPackageName,
      )
    }

    Function("bootstrap") {
      appContext.reactContext?.let(InstallSource::bootstrap)
    }

    Function("openInstallerUpdate") {
      appContext.reactContext?.let(InstallSource::openInstallerUpdate) ?: false
    }
  }
}
