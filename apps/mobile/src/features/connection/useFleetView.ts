import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { liveFleetView } from "@t3tools/client-runtime/fleet";
import type { EnvironmentId, FleetHostRecord } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";

import { m } from "../../i18n/messages";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { fleetCoordinator, fleetView, type FleetView } from "./fleetView";

export interface FleetViewState {
  readonly view: FleetView | null;
  readonly error: string | null;
  readonly loading: boolean;
  readonly refresh: () => void;
}

/** Members and their published records, read from one coordinator host. */
export function useFleetView(coordinator: EnvironmentId | null): FleetViewState {
  const options = { reportFailure: false, reportDefect: false };
  const members = useAtomCommand(serverEnvironment.fleetMembers, options);
  const hostRecord = useAtomCommand(serverEnvironment.fleetHostRecord, options);
  const [state, setState] = useState<{
    readonly coordinator: EnvironmentId | null;
    readonly view: FleetView | null;
    readonly error: string | null;
    readonly loading: boolean;
  }>({ coordinator: null, view: null, error: null, loading: false });
  const generation = useRef(0);

  async function load(environmentId: EnvironmentId) {
    const current = ++generation.current;
    const listed = await members({ environmentId, input: {} });
    if (current !== generation.current) return;
    if (listed._tag === "Failure") {
      const failure = isAtomCommandInterrupted(listed) ? null : squashAtomCommandFailure(listed);
      setState((previous) => ({
        coordinator: environmentId,
        // A refresh that fails keeps the names already on screen. Wiping the view makes a share
        // card fall back to raw environment ids.
        view: previous.coordinator === environmentId ? previous.view : null,
        loading: false,
        error:
          failure instanceof Error ? (errorDisplayMessage(failure, m) ?? failure.message) : null,
      }));
      return;
    }
    const results = await Promise.all(
      listed.value.members.map((member) =>
        hostRecord({ environmentId, input: { environmentId: member.environmentId } }),
      ),
    );
    if (current !== generation.current) return;
    // A member that has not published yet keeps an empty row.
    const records: FleetHostRecord[] = results.flatMap((result) =>
      result._tag === "Success" ? [result.value] : [],
    );
    setState({
      coordinator: environmentId,
      view: fleetView(listed.value.members, records),
      error: null,
      loading: false,
    });
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the fleet from the coordinator host whenever that host changes
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- the state is set when the host answers, after the effect returns
    if (coordinator !== null) void load(coordinator);
    else generation.current++;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- load is rebuilt every render; reload only when the coordinator changes
  }, [coordinator]);

  const own = state.coordinator === coordinator && coordinator !== null;
  return {
    view: own ? state.view : null,
    error: own ? state.error : null,
    loading: own ? state.loading : coordinator !== null,
    refresh: () => {
      if (coordinator === null) return;
      setState((previous) => ({ ...previous, coordinator, loading: true }));
      void load(coordinator);
    },
  };
}

/**
 * The fleet as the first connected fleet host reports it, with every connected host's agents taken
 * from its live snapshot. No coordinator when none is connected.
 */
export function useFleet(): FleetViewState & { readonly coordinator: EnvironmentId | null } {
  const { connectedEnvironments } = useRemoteConnections();
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);
  const coordinator = fleetCoordinator(
    connectedEnvironments.map((environment) => environment.environmentId),
    (environmentId) => serverConfigs.get(environmentId)?.environment.capabilities.fleet === true,
  );
  const fleet = useFleetView(coordinator);
  const view =
    fleet.view === null
      ? null
      : {
          model: liveFleetView(fleet.view.model, (environmentId) => {
            const config = serverConfigs.get(environmentId);
            return config === undefined || config === null
              ? undefined
              : {
                  providers: config.providers,
                  providerInstances: config.settings.providerInstances,
                };
          }),
        };
  return { coordinator, ...fleet, view };
}
