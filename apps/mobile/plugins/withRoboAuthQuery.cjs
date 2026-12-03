const { withAndroidManifest } = require("expo/config-plugins");

/** Let this app see the installed Robo Auth authenticator. */
function withRoboAuthQuery(config) {
  return withAndroidManifest(config, (config) => {
    const manifest = config.modResults.manifest;
    const queries = manifest.queries ?? [];
    const named = queries.flatMap((query) => query.package ?? []);
    const present = named.some((item) => item.$?.["android:name"] === "ai.robo.auth");
    if (!present) {
      queries.push({ package: [{ $: { "android:name": "ai.robo.auth" } }] });
    }
    manifest.queries = queries;
    return config;
  });
}

module.exports = withRoboAuthQuery;
