function fleetAppLinkScheme() {
  if (process.env.T3CODE_FLEET_NO_CLOUD !== "1") return "t3code";
  const direct = process.env.T3CODE_LINK_ROUTER_SCHEME?.trim();
  if (direct) return direct;
  const raw = process.env.T3CODE_LINK_ROUTER_JSON?.trim();
  if (raw) {
    try {
      const scheme = JSON.parse(raw).scheme;
      if (typeof scheme === "string" && scheme.length > 0) return scheme;
    } catch {
      // A bad router document still has to produce a fleet scheme, not t3code.
    }
  }
  return "robocode";
}

module.exports = function (api) {
  const fleetPrivate = process.env.T3CODE_FLEET_NO_CLOUD === "1";
  const appLinkScheme = fleetAppLinkScheme();
  // Vite's test loader stubs cache as a function. Metro provides cache.using.
  if (typeof api.cache.using === "function") {
    api.cache.using(() => `${fleetPrivate ? "fleet" : "vendor"}:${appLinkScheme}`);
  } else {
    api.cache(true);
  }
  return {
    presets: [["babel-preset-expo", { unstable_transformImportMeta: true }]],
    plugins: [
      {
        name: "inline-fleet-private",
        visitor: {
          Identifier(path) {
            if (path.scope.hasBinding(path.node.name)) return;
            if (path.node.name === "__T3CODE_FLEET_PRIVATE__") {
              path.replaceWith({ type: "BooleanLiteral", value: fleetPrivate });
              return;
            }
            if (path.node.name === "__T3CODE_APP_LINK_SCHEME__") {
              path.replaceWith({ type: "StringLiteral", value: appLinkScheme });
            }
          },
        },
      },
    ],
  };
};
