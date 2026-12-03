import { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { fleetPrivateWeb } from "../fleetPrivate";
import { getLocalStorageItem, setLocalStorageItem } from "../hooks/useLocalStorage";
import { appAtomRegistry } from "../rpc/atomRegistry";

/** The app's own server on this machine, if it runs one. */
const localPrimaryEnvironmentIdAtom = Atom.make((get) => {
  for (const [environmentId, entry] of get(environmentCatalog.catalogValueAtom).entries) {
    if (entry.target._tag === "PrimaryConnectionTarget") {
      return environmentId;
    }
  }
  return null;
}).pipe(Atom.withLabel("web-local-primary-environment-id"));

const DEFAULT_HOST_STORAGE_KEY = "t3code:fleet:default-host:v1";

/** The fleet host the owner chose as the default; a fleet client runs no server of its own. */
export const defaultHostPreferenceAtom = Atom.make<EnvironmentId | null>(
  fleetPrivateWeb ? getLocalStorageItem(DEFAULT_HOST_STORAGE_KEY, EnvironmentId) : null,
).pipe(Atom.keepAlive, Atom.withLabel("web-fleet-default-host"));

export function setDefaultHost(environmentId: EnvironmentId): void {
  setLocalStorageItem(DEFAULT_HOST_STORAGE_KEY, environmentId, EnvironmentId);
  appAtomRegistry.set(defaultHostPreferenceAtom, environmentId);
}

/** The chosen host while the client knows it, else the first host it connected to. */
export function resolveDefaultHost(
  preferred: EnvironmentId | null,
  environmentIds: Iterable<EnvironmentId>,
): EnvironmentId | null {
  let first: EnvironmentId | null = null;
  for (const environmentId of environmentIds) {
    if (environmentId === preferred) return environmentId;
    first ??= environmentId;
  }
  return first;
}

/** Fleet builds: the default host stands in for the primary every "which host" default reads. */
export const primaryEnvironmentIdAtom = Atom.make((get) => {
  const local = get(localPrimaryEnvironmentIdAtom);
  if (local !== null || !fleetPrivateWeb) return local;
  return resolveDefaultHost(
    get(defaultHostPreferenceAtom),
    get(environmentCatalog.catalogValueAtom).entries.keys(),
  );
}).pipe(Atom.withLabel("web-primary-environment-id"));

export const hostEnvironmentIdAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-host-environment-id"),
);

// This computer's environment: the primary, else a connection to the service sharing the app's T3 home.
export function createLocalEnvironmentIdAtom(input: {
  readonly primaryEnvironmentIdAtom: Atom.Atom<EnvironmentId | null>;
  readonly hostEnvironmentIdAtom: Atom.Atom<string | null>;
  readonly catalogValueAtom: Atom.Atom<{ readonly entries: ReadonlyMap<EnvironmentId, unknown> }>;
}) {
  return Atom.make((get) => {
    const primaryEnvironmentId = get(input.primaryEnvironmentIdAtom);
    if (primaryEnvironmentId !== null) return primaryEnvironmentId;
    const hostEnvironmentId = get(input.hostEnvironmentIdAtom);
    for (const environmentId of get(input.catalogValueAtom).entries.keys()) {
      if (environmentId === hostEnvironmentId) return environmentId;
    }
    return null;
  }).pipe(Atom.withLabel("web-local-environment-id"));
}

// "This computer" stays this computer in fleet builds, never the default host.
export const localEnvironmentIdAtom = createLocalEnvironmentIdAtom({
  primaryEnvironmentIdAtom: localPrimaryEnvironmentIdAtom,
  hostEnvironmentIdAtom,
  catalogValueAtom: environmentCatalog.catalogValueAtom,
});

export function startHostEnvironmentLookup(): void {
  void window.desktopBridge
    ?.getHostEnvironmentId?.()
    .then((environmentId) => appAtomRegistry.set(hostEnvironmentIdAtom, environmentId))
    .catch(() => {});
}
