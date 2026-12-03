const fs = require("node:fs");
const path = require("node:path");
const { withAndroidManifest, withDangerousMod } = require("expo/config-plugins");

const ASSET = "fleet-bootstrap.json";
const MAX_BYTES = 65_536;

/**
 * Ship the installation's client bootstrap inside the Android package as an asset, where the app
 * reads it and cannot rewrite it. app.config.ts validates the document; this only writes it.
 */
function withFleetBootstrapAsset(config, { json }) {
  return withDangerousMod(config, [
    "android",
    async (config) => {
      const assets = path.join(config.modRequest.platformProjectRoot, "app/src/main/assets");
      fs.mkdirSync(assets, { recursive: true });
      fs.writeFileSync(path.join(assets, ASSET), json);
      return config;
    },
  ]);
}

/** The owner-identity app this package must be able to see to ask it for an account. */
function withAuthenticatorQuery(config, packageName) {
  return withAndroidManifest(config, (config) => {
    const manifest = config.modResults.manifest;
    const queries = manifest.queries ?? [];
    const named = queries.flatMap((query) => query.package ?? []);
    if (!named.some((item) => item.$?.["android:name"] === packageName)) {
      queries.push({ package: [{ $: { "android:name": packageName } }] });
    }
    manifest.queries = queries;
    return config;
  });
}

function withFleetBootstrap(config, props) {
  const json = props?.json;
  if (typeof json !== "string") return config;
  if (Buffer.byteLength(json, "utf8") > MAX_BYTES) {
    throw new Error(`The fleet bootstrap must be at most ${MAX_BYTES} bytes.`);
  }
  let next = withFleetBootstrapAsset(config, { json });
  for (const packageName of props.authenticatorPackages ?? []) {
    next = withAuthenticatorQuery(next, packageName);
  }
  return next;
}

module.exports = withFleetBootstrap;
module.exports.FLEET_BOOTSTRAP_ASSET = ASSET;
module.exports.FLEET_BOOTSTRAP_MAX_BYTES = MAX_BYTES;
