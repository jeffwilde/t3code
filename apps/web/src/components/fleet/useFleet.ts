import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { useRef } from "react";
import { liveFleetView, type FleetViewModel } from "@t3tools/client-runtime/fleet";
import type { EnvironmentId, FleetMember } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { environmentServerConfigsAtom } from "../../state/server";
import { useAppFleetClient } from "./appFleetClient";
import type { FleetClient } from "./fleetClient";
import { fleetViewAtom } from "./fleetModels";
import { useFleetAtom } from "./fleetRun";

export interface Fleet {
  readonly fleetClient: FleetClient | null;
  /** The host that answers for the fleet and runs its changes; null when none is connected. */
  readonly coordinator: EnvironmentId | null;
  readonly members: ReadonlyArray<FleetMember>;
  /**
   * The fleet with every connected host's agents taken from its live snapshot, the same one the
   * agent screens draw; host records fill in only for hosts this app is not connected to.
   */
  readonly view: FleetViewModel | null;
  readonly error: string | null;
  readonly refresh: () => void;
}

const NO_FLEET = Atom.make(
  AsyncResult.initial<
    { readonly members: ReadonlyArray<FleetMember>; readonly view: FleetViewModel },
    unknown
  >(false),
).pipe(Atom.withLabel("web-fleet:none"));

/** The fleet as the coordinator reports it. Phone, desktop and web read it the same way. */
export function useFleet(): Fleet {
  const client = useAppFleetClient();
  const primary = usePrimaryEnvironmentId();
  const coordinator = client === null ? null : primary;
  const atom =
    client === null || coordinator === null ? NO_FLEET : fleetViewAtom(client, coordinator);
  const { value, error } = useFleetAtom(atom);
  const refresh = useAtomRefresh(atom);
  const configs = useAtomValue(environmentServerConfigsAtom);
  const retained = useRef<{
    readonly coordinator: EnvironmentId;
    readonly value: NonNullable<typeof value>;
  } | null>(null);
  if (coordinator !== null && value !== null) retained.current = { coordinator, value };
  // A failed refresh keeps the last member list, so a share card does not fall back to raw ids.
  const current =
    value ?? (retained.current?.coordinator === coordinator ? retained.current.value : null);
  const view =
    current === null
      ? null
      : liveFleetView(current.view, (environmentId) => {
          const config = configs.get(environmentId);
          return config === undefined
            ? undefined
            : { providers: config.providers, providerInstances: config.settings.providerInstances };
        });
  return {
    fleetClient: client,
    coordinator,
    members: current?.members ?? [],
    view,
    error,
    refresh,
  };
}
