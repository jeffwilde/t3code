# t3-robo-diagnostics

Connects RoboCode Android (`ai.robo.t3code`) to Robo Shared Diagnostics. The app hands
content-free reports to the Robo Apps broker (`ai.robo.apps`) over signer-checked local IPC;
Robo Apps sends them to `apps.robo.ai`, which publishes them to Liveplane. The app itself adds
no network permission and holds no diagnostics credential.

`android/src/main/java/ai/robo/diagnostics` is the consumer half of the shared SDK 0.1.0,
copied unchanged from `github.com/jeffwilde/robo-android-apps` `android/robo-diagnostics`
(last changed in `2ab8297dd4316043941ef57cc1b784ba2d332f7a`). The broker-only classes
(`DiagnosticBrokerProvider`, `DiagnosticBrokerStore`, `SupportSession`) stay in Robo Apps.
Do not edit the copied files: change the SDK there and copy it again.

The schema admits only fixed labels and numbers, so host names, provider names, messages and
URLs can never be reported. `src/features/observability/roboDiagnostics.ts` maps RoboCode state
onto it; nixfig `AGENTS.md` ("App debug information") documents the codes.
