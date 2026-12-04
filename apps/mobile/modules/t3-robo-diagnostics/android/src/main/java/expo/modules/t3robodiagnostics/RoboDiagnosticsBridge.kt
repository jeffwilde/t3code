package expo.modules.t3robodiagnostics

import ai.robo.diagnostics.DiagnosticSchema
import ai.robo.diagnostics.RoboDiagnostics
import android.content.Context
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicReference

/**
 * The app's side of Robo Shared Diagnostics. Every value is checked against the SDK schema before it
 * is queued, so a bad event is refused here instead of failing later on the SDK worker.
 */
object RoboDiagnosticsBridge {
  const val BROKER_PACKAGE = "ai.robo.apps"
  private val KINDS = setOf("state", "failure", "performance", "support")

  private val snapshot = AtomicReference(JSONObject().put("operation", "snapshot"))
  @Volatile private var onRefresh: (() -> Unit)? = null

  /** Registers the support-session checks; `refresh` asks JS to report its state again. */
  fun install(context: Context, refresh: () -> Unit) {
    onRefresh = refresh
    val diagnostics = RoboDiagnostics.get(context)
    diagnostics.registerCheck("snapshot") { JSONObject(snapshot.get().toString()) }
    diagnostics.registerCheck("refresh") {
      onRefresh?.invoke()
      JSONObject(snapshot.get().toString())
    }
  }

  fun uninstall() {
    onRefresh = null
  }

  /** False when the kind, data or operation id is outside the schema; nothing is queued then. */
  fun event(context: Context, kind: String, data: String, operationId: String?): Boolean {
    if (kind !in KINDS) return false
    val json = valid(data) ?: return false
    if (operationId != null && runCatching { DiagnosticSchema.uuid(operationId) }.isFailure) return false
    RoboDiagnostics.get(context).event(kind, json, operationId)
    return true
  }

  fun setSnapshot(data: String): Boolean {
    val json = valid(data) ?: return false
    snapshot.set(json)
    return true
  }

  fun snapshotJson(): String = snapshot.get().toString()

  fun status(context: Context): Map<String, Any?> {
    val sdk = runCatching { RoboDiagnostics.get(context).snapshot() }.getOrNull()
    return mapOf(
      "brokerInstalled" to brokerInstalled(context),
      "ready" to (sdk?.optBoolean("ready") ?: false),
      // 0 before the first delivery; 200 delivered; 403 broker missing or untrusted; 503 retrying.
      "lastDeliveryStatus" to (sdk?.optInt("lastDeliveryStatus") ?: 0),
      "queuedEvents" to (sdk?.optInt("queuedEvents") ?: 0),
      "pendingBatch" to (sdk?.optBoolean("pendingBatch") ?: false),
      "droppedEvents" to (sdk?.optLong("droppedEvents")?.toDouble() ?: 0.0),
    )
  }

  fun openSupport(context: Context): Boolean = RoboDiagnostics.openSupport(context)

  private fun valid(data: String): JSONObject? =
    runCatching { DiagnosticSchema.data(JSONObject(data)) }.getOrNull()

  private fun brokerInstalled(context: Context): Boolean =
    runCatching { context.packageManager.getPackageInfo(BROKER_PACKAGE, 0) }.isSuccess
}
