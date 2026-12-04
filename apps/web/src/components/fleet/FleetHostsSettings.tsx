import { hostsOnOtherVersions, readableVersion } from "@t3tools/client-runtime/fleet";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import type { EnvironmentId, FleetMember } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { ChevronLeftIcon, ChevronRightIcon, EllipsisIcon } from "lucide-react";
import { T, useGT, useLocale } from "gt-react";
import { useEffect, useState } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { ensureLocalApi } from "../../localApi";
import { useAtomCommand } from "../../state/use-atom-command";
import { useEnvironments, type EnvironmentPresentation } from "../../state/environments";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { FleetChanges } from "./FleetChanges";
import { FleetClientContext } from "./fleetClient";
import { useFleet, type Fleet } from "./useFleet";
import { useFleetOperations, type FleetOperations } from "./useFleetOperations";

/**
 * Settings > Robo account & hosts in RoboCode: who is signed in, and the one list of hosts.
 * `hostId` opens one host's screen, where it can be removed. The phone shows the same screens.
 */
export function FleetHostsSettings({ hostId }: { readonly hostId?: string | undefined }) {
  const fleet = useFleet();
  const operations = useFleetOperations(fleet);
  const { environments } = useEnvironments();
  return (
    <FleetClientContext value={fleet.fleetClient}>
      <SettingsPageContainer>
        {hostId === undefined ? (
          <>
            <RoboAccountSection />
            <FleetChanges fleet={fleet} operations={operations} />
            <HostList fleet={fleet} operations={operations} environments={environments} />
          </>
        ) : (
          <>
            <Link
              to="/settings/connections"
              search={{}}
              className="inline-flex w-fit items-center gap-1 px-3 text-sm text-muted-foreground hover:text-foreground sm:px-4"
            >
              <ChevronLeftIcon className="size-4" />
              <T>All hosts</T>
            </Link>
            <HostDetail
              hostId={hostId}
              fleet={fleet}
              operations={operations}
              environment={environments.find((entry) => entry.environmentId === hostId)}
            />
          </>
        )}
      </SettingsPageContainer>
    </FleetClientContext>
  );
}

type RoboPhase = "checking" | "signed-out" | "signing-in" | "signed-in";

/** The desktop app signs in with Robo to find its hosts; a browser reaches them through one host. */
function RoboAccountSection() {
  const gt = useGT();
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const [phase, setPhase] = useState<RoboPhase>("checking");
  const [failed, setFailed] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reads the desktop shell's saved Robo session once.
  useEffect(() => {
    const session = bridge?.fleetSession;
    if (session === undefined) return;
    let stopped = false;
    void session()
      .then((result) => {
        if (!stopped) setPhase(result.signedIn ? "signed-in" : "signed-out");
      })
      .catch(() => {
        if (!stopped) setPhase("signed-out");
      });
    return () => {
      stopped = true;
    };
  }, [bridge]);
  if (bridge?.fleetSession === undefined || bridge.startFleetSignIn === undefined) return null;
  const start = bridge.startFleetSignIn;
  const forget = bridge.signOutOfFleet;
  const signOut = () => {
    if (forget === undefined) return;
    void ensureLocalApi()
      .dialogs.confirm(
        gt`Sign out of Robo? This removes the Robo account from this app. Your hosts and conversations stay.`,
        { variant: "destructive" },
      )
      .then((confirmed) => {
        if (!confirmed) return;
        setFailed(false);
        void forget()
          .then((result) => {
            if (result.ok) setPhase("signed-out");
            else setSignOutFailed(true);
          })
          .catch(() => setSignOutFailed(true));
      });
  };
  const signIn = () => {
    setFailed(false);
    setPhase("signing-in");
    void start()
      .then((result) => {
        setFailed(!result.ok);
        setPhase(result.ok ? "signed-in" : "signed-out");
      })
      .catch(() => {
        setFailed(true);
        setPhase("signed-out");
      });
  };
  return (
    <SettingsSection id="robo-account" title={gt`Robo account`}>
      {phase === "signed-in" ? (
        <SettingsRow
          title={gt`Signed in`}
          description={gt`Robo account`}
          status={
            signOutFailed ? (
              <p role="alert" className="text-destructive">
                <T>Sign-out did not finish. Try again.</T>
              </p>
            ) : undefined
          }
          control={
            forget === undefined ? undefined : (
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost-muted"
                      aria-label={gt`Robo account options`}
                    />
                  }
                >
                  <EllipsisIcon className="size-4" />
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuItem variant="destructive" onClick={signOut}>
                    <T>Sign out</T>
                  </MenuItem>
                </MenuPopup>
              </Menu>
            )
          }
        />
      ) : (
        <SettingsRow
          title={gt`Sign in with Robo`}
          description={
            phase === "signing-in"
              ? gt`Continue in your browser. This app connects your hosts after that.`
              : gt`Finds your hosts and connects to all of them.`
          }
          status={
            failed ? (
              <p role="alert" className="text-destructive">
                <T>Sign-in did not finish. Try again.</T>
              </p>
            ) : undefined
          }
          control={
            <Button size="sm" disabled={phase !== "signed-out"} onClick={signIn}>
              {phase === "signing-in" ? gt`Waiting for the browser…` : gt`Sign in`}
            </Button>
          }
        />
      )}
    </SettingsSection>
  );
}

function connectionLabel(
  phase: EnvironmentConnectionPhase | undefined,
  gt: ReturnType<typeof useGT>,
) {
  switch (phase) {
    case "connected":
      return gt`Connected`;
    case "connecting":
    case "reconnecting":
      return gt`Connecting…`;
    case "offline":
    case "available":
      return gt`Offline. Retrying.`;
    case "error":
    case "unsupported":
      return gt`Could not connect`;
    case undefined:
      return gt`Not connected to this app`;
  }
}

function HostList({
  fleet,
  operations,
  environments,
}: {
  readonly fleet: Fleet;
  readonly operations: FleetOperations;
  readonly environments: ReadonlyArray<EnvironmentPresentation>;
}) {
  const gt = useGT();
  const records = (fleet.view?.hosts ?? []).flatMap(({ record }) => record ?? []);
  const drifted = hostsOnOtherVersions(records);
  const byName = (left: { name: string }, right: { name: string }) =>
    left.name.localeCompare(right.name, undefined, { sensitivity: "base" });
  // The fleet's members when the coordinator lists them; else the hosts this app reaches itself.
  const members: ReadonlyArray<FleetMember> =
    fleet.view !== null
      ? fleet.members
      : environments.map((environment) => ({
          environmentId: environment.environmentId,
          name: environment.label,
          origin: environment.displayUrl ?? environment.environmentId,
        }));
  const hosts = [...members].sort(byName);
  const others =
    fleet.view === null
      ? []
      : environments.filter(
          (environment) =>
            !members.some((member) => member.environmentId === environment.environmentId),
        );
  const retryNow = useAtomCommand(environmentCatalog.retryNow);
  const [pending, setPending] = useState(false);
  const start = (request: Parameters<FleetOperations["start"]>[0]) => {
    setPending(true);
    void operations.start(request).finally(() => setPending(false));
  };
  return (
    <>
      <SettingsSection
        id="hosts"
        title={gt`Hosts`}
        headerAction={
          fleet.fleetClient !== null && fleet.coordinator !== null ? (
            <Button size="sm" variant="ghost-muted" onClick={fleet.refresh}>
              <T>Refresh</T>
            </Button>
          ) : undefined
        }
      >
        {hosts.length === 0 ? (
          <SettingsRow
            title={gt`No hosts yet`}
            description={gt`Sign in with Robo, or add a host, to see it here.`}
          />
        ) : null}
        {hosts.map((member) => {
          const environment = environments.find(
            (entry) => entry.environmentId === member.environmentId,
          );
          const state = connectionLabel(environment?.connection.phase, gt);
          const failed =
            environment?.connection.phase === "error" ||
            environment?.connection.phase === "unsupported";
          return (
            <div
              key={member.environmentId}
              data-slot="settings-row"
              className="flex items-center gap-2 pe-3 sm:pe-4"
            >
              <Link
                to="/settings/connections"
                search={{ host: member.environmentId }}
                className="flex min-w-0 flex-1 items-center gap-3 py-3 ps-3 outline-none hover:bg-accent/40 focus-visible:bg-accent/40 sm:ps-4"
              >
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="truncate text-sm font-medium text-foreground">
                    {member.name}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {drifted.has(member.environmentId)
                      ? gt`${{ state }} · Different version from other hosts`
                      : state}
                  </span>
                </span>
                {failed ? null : (
                  <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
                )}
              </Link>
              {failed ? (
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={gt`Retry ${{ host: member.name }}`}
                  onClick={() => void retryNow(member.environmentId)}
                >
                  <T>Retry</T>
                </Button>
              ) : null}
            </div>
          );
        })}
        {fleet.fleetClient !== null && fleet.coordinator !== null ? (
          <SettingsRow
            title={gt`Add a host`}
            description={gt`Install RoboCode on another machine and add it here.`}
            control={
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => start({ kind: "host.add" })}
              >
                {gt({ context: "button, adds a host" })`Add`}
              </Button>
            }
          />
        ) : null}
        {fleet.error ? (
          <SettingsRow
            title={gt`Could not read your hosts`}
            description={fleet.error}
            control={
              <Button size="sm" variant="outline" onClick={fleet.refresh}>
                <T>Try again</T>
              </Button>
            }
          />
        ) : null}
      </SettingsSection>
      {others.length > 0 ? (
        <SettingsSection id="other-hosts" title={gt`Not in your Robo account`}>
          {others.map((environment) => (
            <SettingsRow
              key={environment.environmentId}
              title={environment.label}
              description={connectionLabel(environment.connection.phase, gt)}
              control={
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() =>
                    start({
                      kind: "host.add",
                      member: {
                        environmentId: environment.environmentId,
                        name: environment.label,
                        origin: environment.displayUrl ?? environment.environmentId,
                      },
                    })
                  }
                >
                  <T>Add to your hosts</T>
                </Button>
              }
            />
          ))}
        </SettingsSection>
      ) : null}
    </>
  );
}

/** One host: whether this app reaches it, the RoboCode it runs, and removing it. */
function HostDetail({
  hostId,
  fleet,
  operations,
  environment,
}: {
  readonly hostId: string;
  readonly fleet: Fleet;
  readonly operations: FleetOperations;
  readonly environment: EnvironmentPresentation | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [details, setDetails] = useState(false);
  const retryNow = useAtomCommand(environmentCatalog.retryNow);
  const host = fleet.view?.hosts.find(({ member }) => member.environmentId === hostId);
  const name = host?.member.name ?? environment?.label ?? hostId;
  const version = host?.record?.serverVersion;
  const remove = () =>
    void ensureLocalApi()
      .dialogs.confirm(
        gt`Remove ${{ host: name }}? Your other hosts stop trusting ${{ host: name }} and stop sharing sign-ins with it. ${{ host: name }} keeps the sign-ins it already has. To cut them off, sign in to each agent again.`,
        { variant: "destructive" },
      )
      .then((confirmed) => {
        if (confirmed) {
          void operations.start({ kind: "host.remove", environmentId: hostId as EnvironmentId });
        }
      });
  return (
    <>
      <h1 className="px-3 text-lg font-semibold text-foreground sm:px-4">{name}</h1>
      <FleetChanges fleet={fleet} operations={operations} />
      <SettingsSection id="host-status" title={gt`Status`} hideTitle>
        <SettingsRow
          title={gt`Status`}
          description={connectionLabel(environment?.connection.phase, gt)}
          control={
            environment !== undefined && environment.connection.phase !== "connected" ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void retryNow(environment.environmentId)}
              >
                <T>Reconnect</T>
              </Button>
            ) : undefined
          }
        />
        {version !== undefined ? (
          <SettingsRow
            title={gt`RoboCode version`}
            description={readableVersion(version, locale)}
            control={
              // The full build id, only when the readable version leaves something out.
              readableVersion(version, locale) === version ? undefined : (
                <Button
                  size="sm"
                  variant="ghost-muted"
                  aria-expanded={details}
                  onClick={() => setDetails((open) => !open)}
                >
                  <T>Details</T>
                </Button>
              )
            }
          >
            {details ? (
              <p className="select-text pb-2 font-mono text-xs text-muted-foreground">{version}</p>
            ) : null}
          </SettingsRow>
        ) : null}
      </SettingsSection>
      {host !== undefined && fleet.coordinator !== null ? (
        <SettingsSection id="host-remove" title={gt`Remove host`} hideTitle>
          {hostId === fleet.coordinator ? (
            <SettingsRow
              title={gt`Remove host`}
              description={gt`This host coordinates the others and cannot be removed here.`}
            />
          ) : (
            <SettingsRow
              title={gt`Remove host`}
              description={gt`Your other hosts stop trusting ${{ host: name }}.`}
              control={
                <Button size="sm" variant="destructive-outline" onClick={remove}>
                  <T>Remove</T>
                </Button>
              }
            />
          )}
        </SettingsSection>
      ) : null}
    </>
  );
}
