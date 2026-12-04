package expo.modules.t3robodiagnostics

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [36])
class RoboDiagnosticsBridgeTest {
  private val context get() = RuntimeEnvironment.getApplication()

  @Test
  fun queuesOnlySchemaEvents() {
    assertTrue(
      RoboDiagnosticsBridge.event(
        context,
        "state",
        """{"operation":"session","phase":"connected","count":2,"queueDepth":4,"connected":true}""",
        "7f0c8d1e-2b3a-4c5d-8e6f-0a1b2c3d4e5f",
      ),
    )
    // Free text, an unknown kind and a malformed operation id never reach the journal.
    assertFalse(RoboDiagnosticsBridge.event(context, "state", """{"host":"apex"}""", null))
    assertFalse(RoboDiagnosticsBridge.event(context, "state", """{"phase":"apex"}""", null))
    assertFalse(RoboDiagnosticsBridge.event(context, "process.start", "{}", null))
    assertFalse(RoboDiagnosticsBridge.event(context, "state", "{}", "not-a-uuid"))
  }

  @Test
  fun keepsTheLastValidSnapshot() {
    assertTrue(RoboDiagnosticsBridge.setSnapshot("""{"operation":"snapshot","count":3,"queueDepth":4}"""))
    assertFalse(RoboDiagnosticsBridge.setSnapshot("""{"operation":"snapshot","token":"secret"}"""))
    assertEquals(3, JSONObject(RoboDiagnosticsBridge.snapshotJson()).getInt("count"))
  }

  @Test
  fun reportsAMissingBroker() {
    assertEquals(false, RoboDiagnosticsBridge.status(context)["brokerInstalled"])
  }
}
