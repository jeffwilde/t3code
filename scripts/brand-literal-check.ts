#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - A one-shot CI check; synchronous Node APIs keep it small.
// Fails when client source gains a bare "T3 Code" string or JSX text. Fleet builds say RoboCode
// only where copy passes through brand() or the translators, so a bare literal leaks the vendor
// name. Wrap it with brand() from the app's i18n/brandCopy, or put it in a gt/msg string.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const ROOTS = ["apps/web/src", "apps/mobile/src"];
// A quoted or template literal, or JSX text, that starts with the product name.
const LITERAL = /["'>`]T3 Code/g;
// Already branded: brand("T3 Code…"), a gt/msg interpolation ${{ product: "T3 Code" }}, <T>T3 Code…,
// or a gt/msg/part tagged template, which the translators brand.
const BRANDED =
  /brand\(["']T3 Code|\$\{\{ ?\w+: "T3 Code" ?\}\}|<T>T3 Code|\b(?:gt|msg|part)`T3 Code/g;

// Known occurrences per file, as of the check's introduction. Lower a count when you fix one;
// do not raise it.
const ALLOWED: Record<string, number> = {
  "apps/web/src/branding.ts": 1, // the fleet-aware base name itself
  "apps/web/src/desktopAppActivation.ts": 3,
  "apps/web/src/connection/clientMetadata.ts": 2,
  "apps/web/src/components/sidebar/UpdateEverythingDialog.tsx": 1,
  "apps/web/src/components/settings/IntegrationsSettings.tsx": 1,
  "apps/web/src/components/settings/ThemePreviewCircles.tsx": 1,
  "apps/web/src/components/settings/LinkedEnvironmentsSettings.tsx": 1,
  "apps/web/src/components/chat/turnDetailAnnouncement.ts": 1,
  "apps/web/src/components/chat/TimelineAssistantRows.tsx": 2,
  "apps/web/src/components/mcp/UseInAnotherAppDialog.tsx": 1,
  "apps/web/src/hooks/useOpenLocalWorkspace.ts": 1,
  "apps/web/src/hooks/useStartTriage.ts": 1,
  "apps/web/src/lib/bootError.ts": 3,
  "apps/mobile/src/features/showcase/showcaseAgentActivity.ts": 1,
  "apps/mobile/src/lib/authClientMetadata.ts": 1,
  "apps/mobile/src/lib/mobileTheme.ts": 1,
  "apps/mobile/src/widgets/AgentActivityWidget.tsx": 1,
};

const root = NodePath.resolve(import.meta.dirname, "..");
const failures: string[] = [];

for (const dir of ROOTS) {
  for (const entry of NodeFS.readdirSync(NodePath.join(root, dir), { recursive: true })) {
    const file = NodePath.posix.join(dir, String(entry).replaceAll("\\", "/"));
    if (!/\.tsx?$/.test(file) || /\.(test|spec)\.tsx?$/.test(file)) continue;
    if (file.includes("/i18n/")) continue;
    const lines = NodeFS.readFileSync(NodePath.join(root, file), "utf8").split("\n");
    const hits = lines.flatMap((line, index) => {
      if (/^\s*(\/\/|\/\*|\*)/.test(line)) return [];
      const count = (line.replace(BRANDED, "").match(LITERAL) ?? []).length;
      return Array.from({ length: count }, () => `${file}:${index + 1}: ${line.trim()}`);
    });
    if (hits.length > (ALLOWED[file] ?? 0)) failures.push(...hits);
  }
}

// Server text people read says the product through `productName` from
// @t3tools/shared/otelEnvironment, which is RoboCode in fleet builds.
const SERVER_ROOTS = [
  "apps/server/src",
  ...NodeFS.readdirSync(NodePath.join(root, "packages"))
    .filter((name) => name.startsWith("provider-"))
    .map((name) => `packages/${name}/src/server`)
    .filter((dir) => NodeFS.existsSync(NodePath.join(root, dir))),
];
const SERVER_PHRASE = /\bin T3 Code\b/g;
// Text a model or an agent reads, and upstream text the fleet already rewrites (fleetCopy).
const SERVER_ALLOWED: Record<string, number> = {
  "apps/server/src/mcp/toolkits/device/handlers.ts": 2,
  "packages/provider-core/src/server/runtimeInstructions.ts": 2,
  "packages/provider-cursor/src/server/fleetCopy.ts": 2,
  "packages/provider-cursor/src/server/status.ts": 2,
  "packages/provider-muse/src/server/adapter.ts": 2,
  "packages/provider-pi/src/server/mcpExtensionSource.ts": 2,
};
for (const dir of SERVER_ROOTS) {
  for (const entry of NodeFS.readdirSync(NodePath.join(root, dir), { recursive: true })) {
    const file = NodePath.posix.join(dir, String(entry).replaceAll("\\", "/"));
    if (!/\.ts$/.test(file) || /\.(test|spec)\.ts$/.test(file) || file.includes("/testkit/")) {
      continue;
    }
    const lines = NodeFS.readFileSync(NodePath.join(root, file), "utf8").split("\n");
    const hits = lines.flatMap((line, index) => {
      if (/^\s*(\/\/|\/\*|\*)/.test(line)) return [];
      const count = (line.match(SERVER_PHRASE) ?? []).length;
      return Array.from({ length: count }, () => `${file}:${index + 1}: ${line.trim()}`);
    });
    if (hits.length > (SERVER_ALLOWED[file] ?? 0)) failures.push(...hits);
  }
}

if (failures.length > 0) {
  console.error(
    `The vendor name where fleet builds would show it:\n${failures.join("\n")}\n\n` +
      'In clients, wrap it with brand("T3 Code") or use a gt/msg string; in server text, use productName from @t3tools/shared/otelEnvironment.',
  );
  process.exitCode = 1;
} else {
  console.log(
    `No new bare "T3 Code" strings in ${ROOTS.join(", ")}, and no "in T3 Code" in server text.`,
  );
}
