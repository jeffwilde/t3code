package expo.modules.t3installsource

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE)
class InstallSourceTest {
  @Test
  @Config(sdk = [36])
  fun reportsTheInstallingAndInitiatingPackages() {
    val context = RuntimeEnvironment.getApplication()
    shadowOf(context.packageManager)
      .setInstallSourceInfo(context.packageName, "com.example.browser", "com.example.store")

    val evidence = InstallSource.evidence(context)

    assertEquals(context.packageName, evidence.packageName)
    assertEquals("com.example.store", evidence.installingPackageName)
    assertEquals("com.example.browser", evidence.initiatingPackageName)
  }

  @Test
  @Config(sdk = [24])
  fun readsTheInstallerBeforeInstallSourceInfoExists() {
    val context = RuntimeEnvironment.getApplication()
    shadowOf(context.packageManager)
      .setInstallerPackageName(context.packageName, "com.example.store")

    val evidence = InstallSource.evidence(context)

    assertEquals("com.example.store", evidence.installingPackageName)
    assertNull(evidence.initiatingPackageName)
  }

  @Test
  @Config(sdk = [36])
  fun reportsNoInstallerForAnUnrecordedInstall() {
    assertNull(InstallSource.evidence(RuntimeEnvironment.getApplication()).installingPackageName)
  }

  @Test
  fun readsNoBootstrapWhenThePackageCarriesNone() {
    assertNull(InstallSource.bootstrap(RuntimeEnvironment.getApplication()))
  }

  @Test
  @Config(sdk = [36])
  fun opensThisAppsPageInTheInstallerOnly() {
    val context = RuntimeEnvironment.getApplication()
    shadowOf(context.packageManager)
      .setInstallSourceInfo(context.packageName, null, "com.example.store")

    assertTrue(InstallSource.openInstallerUpdate(context))

    val started = shadowOf(context).nextStartedActivity
    assertEquals("com.example.store", started.`package`)
    assertEquals("market://details?id=${context.packageName}", started.dataString)
  }

  @Test
  @Config(sdk = [36])
  fun opensNothingWithoutAnInstaller() {
    val context = RuntimeEnvironment.getApplication()

    assertFalse(InstallSource.openInstallerUpdate(context))
    assertNull(shadowOf(context).nextStartedActivity)
  }
}
