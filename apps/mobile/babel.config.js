const { precomputeMessages, lowerTaggedTemplates } = require("@generaltranslation/compiler/babel");
const path = require("node:path");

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

function productCopySpecifier(filename) {
  const normalized = filename.replaceAll("\\", "/");
  const marker = "/apps/mobile/src/";
  const index = normalized.lastIndexOf(marker);
  if (index < 0) return null;
  const relFile = normalized.slice(index + marker.length);
  const fromDir = path.posix.dirname(relFile);
  let relative = path.posix.relative(fromDir, "i18n/productCopy");
  if (!relative.startsWith(".")) relative = `./${relative}`;
  return relative;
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
    // GT's plugins stay first so they still see T imported from gt-react-native.
    plugins: [
      precomputeMessages,
      lowerTaggedTemplates,
      function inlineFleetPrivate(babel) {
        const t = babel.types;
        return {
          name: "inline-fleet-private",
          visitor: {
            Identifier(identifierPath) {
              if (identifierPath.scope.hasBinding(identifierPath.node.name)) return;
              if (identifierPath.node.name === "__T3CODE_FLEET_PRIVATE__") {
                identifierPath.replaceWith(t.booleanLiteral(fleetPrivate));
                return;
              }
              if (identifierPath.node.name === "__T3CODE_APP_LINK_SCHEME__") {
                identifierPath.replaceWith(t.stringLiteral(appLinkScheme));
              }
            },
          },
        };
      },
      function rewriteFleetProductCopy(babel) {
        const t = babel.types;
        const branded = new Set(["T", "useGT", "useMessages"]);
        return {
          name: "rewrite-fleet-product-copy",
          visitor: {
            ImportDeclaration(importPath, state) {
              if (importPath.node.source.value !== "gt-react-native") return;
              const filename = state.filename || state.file.opts.filename || "";
              if (
                !filename ||
                filename.includes("node_modules") ||
                filename.includes("productCopy")
              ) {
                return;
              }
              if (/\.test\.|\.spec\./.test(filename)) return;
              const replacement = productCopySpecifier(filename);
              if (!replacement) return;
              const kept = [];
              const moved = [];
              for (const specifier of importPath.node.specifiers) {
                if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") {
                  kept.push(specifier);
                  continue;
                }
                const imported =
                  specifier.imported.type === "Identifier"
                    ? specifier.imported.name
                    : specifier.imported.value;
                if (branded.has(imported)) moved.push(specifier);
                else kept.push(specifier);
              }
              if (moved.length === 0) return;
              const declaration = t.importDeclaration(moved, t.stringLiteral(replacement));
              if (kept.length === 0) importPath.replaceWith(declaration);
              else {
                importPath.node.specifiers = kept;
                importPath.insertAfter(declaration);
              }
            },
          },
        };
      },
    ],
    presets: [["babel-preset-expo", { unstable_transformImportMeta: true }]],
  };
};
