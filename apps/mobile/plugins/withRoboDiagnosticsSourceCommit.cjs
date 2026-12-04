const { AndroidConfig, withAndroidManifest } = require("expo/config-plugins");

const NAME = "ai.robo.diagnostics.sourceCommit";

/**
 * Names the commit the app was built from, so Robo Shared Diagnostics reports carry it next to the
 * version code. The SDK ignores any value that is not a full 40-character commit.
 */
function withRoboDiagnosticsSourceCommit(config, props) {
  const commit = props?.commit;
  if (typeof commit !== "string" || !/^[a-f0-9]{40}$/.test(commit)) return config;
  return withAndroidManifest(config, (config) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(config.modResults);
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(application, NAME, commit);
    return config;
  });
}

module.exports = withRoboDiagnosticsSourceCommit;
