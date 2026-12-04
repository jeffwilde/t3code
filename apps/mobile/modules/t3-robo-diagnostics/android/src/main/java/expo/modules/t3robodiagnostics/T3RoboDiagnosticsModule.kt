package expo.modules.t3robodiagnostics

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class T3RoboDiagnosticsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3RoboDiagnostics")

    Events("onRefresh")

    OnCreate {
      appContext.reactContext?.let { context ->
        RoboDiagnosticsBridge.install(context) { sendEvent("onRefresh", emptyMap<String, Any>()) }
      }
    }

    OnDestroy { RoboDiagnosticsBridge.uninstall() }

    Function("event") { kind: String, data: String, operationId: String? ->
      val context = appContext.reactContext ?: return@Function false
      RoboDiagnosticsBridge.event(context, kind, data, operationId)
    }

    Function("setSnapshot") { data: String -> RoboDiagnosticsBridge.setSnapshot(data) }

    Function("status") {
      appContext.reactContext?.let(RoboDiagnosticsBridge::status)
    }

    Function("openSupport") {
      val activity = appContext.currentActivity ?: appContext.reactContext ?: return@Function false
      RoboDiagnosticsBridge.openSupport(activity)
    }
  }
}
