import { ClientBootstrap } from "@t3tools/contracts";
import { configureFleetAttachService } from "@t3tools/shared/fleetAttach";
import { parseAttachServiceConfig } from "@t3tools/shared/fleet/adapters/attach-service";
import {
  fleetLiveplaneRefFromValue,
  type FleetLiveplaneRef,
} from "@t3tools/shared/fleet/adapters/liveplane";
import { applyDiscoveredFleetTargetDocument } from "@t3tools/shared/fleetTopology";
import {
  fleetRoboConfigFromValue,
  type FleetRoboConfig,
} from "@t3tools/shared/fleet/adapters/robo";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { makeComponentLogger } from "./DesktopObservability.ts";
import { rememberFleetTargetDocument } from "./fleetTargetDocument.ts";

const { logInfo, logWarning } = makeComponentLogger("fleet-client-bootstrap");

/** The installation's client configuration, shipped with the client in a path the app cannot write. */
const CLIENT_BOOTSTRAP_FILE = "fleet-bootstrap.json";

export type ClientBootstrapRefusal = "writable" | "unreadable" | "invalid";

export interface ClientBootstrapRead {
  readonly bootstrap: ClientBootstrap | null;
  readonly path: string | null;
  readonly refused: ReadonlyArray<{
    readonly path: string;
    readonly reason: ClientBootstrapRefusal;
  }>;
}

const decodeClientBootstrap = Schema.decodeUnknownEffect(Schema.fromJsonString(ClientBootstrap));

const GROUP_OR_OTHER_WRITE = 0o022;

// Anything running as the user could otherwise choose the fleet's identity provider and hosts.
const cannotBeRewrittenByUser = Effect.fn("fleetClientBootstrap.cannotBeRewrittenByUser")(
  function* (realPath: string, platform: NodeJS.Platform) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    if (platform !== "win32" && realPath.startsWith("/nix/store/")) return true;
    const directory = path.dirname(realPath);
    if (platform === "win32") {
      const writable = (target: string) =>
        fs.access(target, { writable: true }).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
      return !(yield* writable(realPath)) && !(yield* writable(directory));
    }
    const rootOwned = (info: FileSystem.File.Info) =>
      Option.contains(info.uid, 0) && (info.mode & GROUP_OR_OTHER_WRITE) === 0;
    return rootOwned(yield* fs.stat(realPath)) && rootOwned(yield* fs.stat(directory));
  },
  Effect.orElseSucceed(() => false),
);

/** The first trusted, readable and valid candidate; missing candidates are skipped. */
export const readClientBootstrap = Effect.fn("fleetClientBootstrap.read")(function* (
  candidates: ReadonlyArray<string>,
  platform: NodeJS.Platform,
) {
  const fs = yield* FileSystem.FileSystem;
  const refused: Array<{ path: string; reason: ClientBootstrapRefusal }> = [];
  for (const candidate of candidates) {
    const realPath = yield* fs.realPath(candidate).pipe(Effect.option);
    if (Option.isNone(realPath)) continue;
    if (!(yield* cannotBeRewrittenByUser(realPath.value, platform))) {
      refused.push({ path: candidate, reason: "writable" });
      continue;
    }
    const raw = yield* fs.readFileString(realPath.value).pipe(Effect.option);
    if (Option.isNone(raw)) {
      refused.push({ path: candidate, reason: "unreadable" });
      continue;
    }
    const bootstrap = yield* decodeClientBootstrap(raw.value).pipe(Effect.option);
    if (Option.isNone(bootstrap)) {
      refused.push({ path: candidate, reason: "invalid" });
      continue;
    }
    return { bootstrap: bootstrap.value, path: candidate, refused } satisfies ClientBootstrapRead;
  }
  return { bootstrap: null, path: null, refused } satisfies ClientBootstrapRead;
});

let current: ClientBootstrap | null = null;

/** The owner-identity adapter's settings when the installation names Robo. */
export function fleetRoboConfig(
  bootstrap: ClientBootstrap | null = current,
): FleetRoboConfig | null {
  const identity = bootstrap?.ownerIdentity;
  if (identity?.kind !== "robo" || identity.config === undefined) return null;
  // The installation also names keys other clients use (jwksUrl, ownerGrant); take the three this needs.
  const config = identity.config as Readonly<Record<string, unknown>>;
  return fleetRoboConfigFromValue({
    issuer: config.issuer,
    clientId: config.clientId,
    audience: config.audience,
  });
}

/** A directory's pinned hosts, as the document `fleet-targets.json` would hold them. */
export function fleetTargetPin(bootstrap: ClientBootstrap | null = current): string | null {
  const targets = bootstrap?.directory?.config?.pinnedMembers;
  return targets === undefined ? null : JSON.stringify(targets);
}

/** The Liveplane reference of a directory the installation names, or null. */
export function fleetLiveplaneRef(
  bootstrap: ClientBootstrap | null = current,
): FleetLiveplaneRef | null {
  const directory = bootstrap?.directory;
  if (directory?.kind !== "liveplane") return null;
  return fleetLiveplaneRefFromValue(directory.config?.ref);
}

/**
 * Loads the installation's client configuration, then the fleet's fallback hosts: the members
 * the installation pins, else a cached directory document (`fleet-targets.json`). Signed-in
 * discovery (`discoverFleetTargets`) replaces them with the directory's answer.
 */
export const loadFleetClientConfiguration = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const named = env.T3CODE_FLEET_BOOTSTRAP_FILE?.trim();
  const read = yield* readClientBootstrap(
    [
      ...(named ? [named] : []),
      ...environment.resolveResourcePathCandidates(CLIENT_BOOTSTRAP_FILE),
      ...(environment.platform === "win32" ? [] : [`/etc/robocode/${CLIENT_BOOTSTRAP_FILE}`]),
    ],
    environment.platform,
  );
  current = read.bootstrap;
  const pairing = read.bootstrap?.pairing;
  const attachService =
    pairing?.kind === "attach-service" ? parseAttachServiceConfig(pairing.config) : null;
  configureFleetAttachService(attachService);
  for (const refusal of read.refused) {
    yield* logWarning("ignored a fleet bootstrap file", refusal);
  }
  yield* logInfo("fleet client configuration", {
    bootstrap: read.path,
    ownerIdentity: read.bootstrap?.ownerIdentity?.kind ?? null,
    directory: read.bootstrap?.directory?.kind ?? null,
    attachService: attachService !== null,
  });

  let document = fleetTargetPin(read.bootstrap);
  for (const candidate of [
    path.join(environment.stateDir, "fleet-targets.json"),
    path.join(home, ".local", "share", "t3code-fleet", "fleet-targets.json"),
  ]) {
    if (document !== null) break;
    const contents = yield* fs.readFileString(candidate).pipe(Effect.option);
    if (Option.isSome(contents)) {
      document = contents.value;
      break;
    }
  }
  applyDiscoveredFleetTargetDocument(document);
  rememberFleetTargetDocument(document);
}).pipe(Effect.withSpan("desktop.fleet.loadClientConfiguration"));
