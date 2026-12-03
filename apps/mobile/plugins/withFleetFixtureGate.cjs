const { withAndroidManifest } = require("expo/config-plugins");

/** Development-only marker. Release and the signed RoboCode package cannot apply it. */
function withFleetFixtureGate(config) {
  if (process.env.T3CODE_FLEET_FIXTURE !== "1" || process.env.APP_VARIANT !== "development") {
    throw new Error("Refusing the fleet fixture gate outside a development fixture build.");
  }
  if (config.android?.package !== "com.t3tools.t3code.dev") {
    throw new Error(`Fixture gate refuses package ${config.android?.package ?? "unknown"}.`);
  }
  return withAndroidManifest(config, (config) => {
    const application = config.modResults.manifest.application?.[0];
    if (!application) throw new Error("Android manifest has no application.");
    const meta = application["meta-data"] ?? [];
    const name = "t3code.fleet.fixture";
    if (!meta.some((item) => item.$?.["android:name"] === name)) {
      meta.push({ $: { "android:name": name, "android:value": "true" } });
    }
    application["meta-data"] = meta;
    return config;
  });
}

module.exports = withFleetFixtureGate;
