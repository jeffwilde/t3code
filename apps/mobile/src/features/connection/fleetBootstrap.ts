import type { ClientBootstrap } from "@t3tools/contracts";
import {
  parseAttachServiceConfig,
  type AttachServiceConfig,
} from "@t3tools/shared/fleet/adapters/attach-service";
import {
  fleetLiveplaneRefFromValue,
  type FleetLiveplaneRef,
} from "@t3tools/shared/fleet/adapters/liveplane";
import {
  fleetRoboConfigFromValue,
  type FleetRoboConfig,
} from "@t3tools/shared/fleet/adapters/robo";

import { readClientBootstrap } from "./clientInstallation";

/** The fleet directory: Liveplane is the source of hosts; the pin is only for a missing feed. */
export interface FleetDirectory {
  readonly ref: FleetLiveplaneRef | null;
  /** The installation's pinned members as a target document, `[]` when it pins none. */
  readonly pinnedJson: string;
}

/** What this installation's bootstrap turns on. Each part is null when absent or unusable. */
export interface FleetBootstrapAdapters {
  readonly robo: FleetRoboConfig | null;
  readonly directory: FleetDirectory | null;
  readonly attachService: AttachServiceConfig | null;
}

type AdapterConfig = Readonly<Record<string, unknown>> | undefined;

function roboAdapter(config: AdapterConfig): FleetRoboConfig | null {
  if (config === undefined) return null;
  return fleetRoboConfigFromValue({
    issuer: config.issuer,
    clientId: config.clientId,
    audience: config.audience,
  });
}

/** Only the two keys a target carries, so an annotated member still pins. */
function pinnedTargets(value: unknown): string {
  if (!Array.isArray(value)) return "[]";
  return JSON.stringify(
    value.map((member: unknown) => {
      const record = (member ?? {}) as Record<string, unknown>;
      return { environmentId: record.environmentId, origin: record.origin };
    }),
  );
}

function liveplaneDirectory(config: AdapterConfig): FleetDirectory | null {
  if (config === undefined) return null;
  const ref = fleetLiveplaneRefFromValue(config.ref);
  const pinnedJson = pinnedTargets(config.pinnedMembers);
  return ref === null && pinnedJson === "[]" ? null : { ref, pinnedJson };
}

/** The bootstrap writes ports as numbers; the adapter takes them as strings. */
function attachServiceAdapter(config: AdapterConfig): AttachServiceConfig | null {
  if (config === undefined) return null;
  const port = (value: unknown) =>
    typeof value === "number" && Number.isInteger(value) ? String(value) : value;
  return parseAttachServiceConfig({
    port: port(config.port),
    path: config.path,
    ...(config.originPort === undefined ? {} : { originPort: port(config.originPort) }),
    ...(config.hostnameSuffix === undefined ? {} : { hostnameSuffix: config.hostnameSuffix }),
  });
}

/** Map the bootstrap's adapter references onto the adapters this client implements. */
export function fleetBootstrapAdapters(bootstrap: ClientBootstrap | null): FleetBootstrapAdapters {
  const owner = bootstrap?.ownerIdentity;
  const directory = bootstrap?.directory;
  const pairing = bootstrap?.pairing;
  return {
    robo: owner?.kind === "robo" ? roboAdapter(owner.config) : null,
    directory: directory?.kind === "liveplane" ? liveplaneDirectory(directory.config) : null,
    attachService: pairing?.kind === "attach-service" ? attachServiceAdapter(pairing.config) : null,
  };
}

let installation: FleetBootstrapAdapters | undefined;

/** This installation's adapters, read once from the bootstrap shipped in the package. */
export function installationFleetAdapters(): FleetBootstrapAdapters {
  installation ??= fleetBootstrapAdapters(readClientBootstrap());
  return installation;
}
