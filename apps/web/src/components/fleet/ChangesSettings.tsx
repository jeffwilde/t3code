import type {
  ChangeDeploy,
  ChangePolicy,
  ChangePush,
  DeployReport,
  EnvironmentId,
  FleetError,
  FleetOperation,
  FleetOperationRequest,
} from "@t3tools/contracts";
import type * as Effect from "effect/Effect";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import {
  effectiveMode,
  POLICY_KINDS,
  samePolicy,
  withDefaults,
  withKindMode,
} from "./changePolicy.logic";
import { useFleetClient, type FleetClient } from "./fleetClient";
import { fleetViewAtom, startFleetOperation } from "./fleetModels";
import { FleetOperationPanel } from "./FleetOperationPanel";
import { runFleet, useFleetAtom } from "./fleetRun";

/** Settings → Changes: how an agent's change reaches the fleet, per kind of change (S9). */
export function ChangesSettings({ coordinator }: { readonly coordinator: EnvironmentId }) {
  const client = useFleetClient();
  if (client === null) return null;
  return <ChangesWithClient client={client} coordinator={coordinator} />;
}

function ChangesWithClient({
  client,
  coordinator,
}: {
  readonly client: FleetClient;
  readonly coordinator: EnvironmentId;
}) {
  const gt = useGT();
  const { value, error: loadError } = useFleetAtom(fleetViewAtom(client, coordinator));
  const [draft, setDraft] = useState<ChangePolicy | null>(null);
  const [operations, setOperations] = useState<ReadonlyArray<string>>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const record = value?.view.hosts.find(
    ({ member }) => member.environmentId === coordinator,
  )?.record;
  if (value === null || record === undefined) {
    return loadError ? (
      <p role="alert" className="text-sm text-destructive">
        {loadError}
      </p>
    ) : null;
  }
  const saved = record.change.policy;
  const policy = draft ?? saved;
  const dirty = !samePolicy(policy, saved);
  const automatic = POLICY_KINDS.filter(
    (kind) => effectiveMode(policy, kind).deploy === "automatic",
  );

  const act = async (effect: Effect.Effect<FleetOperation, FleetError>) => {
    if (pending) return;
    setPending(true);
    setError(null);
    const result = await runFleet(effect);
    setPending(false);
    if (!result.ok) {
      setError(result.message ?? gt`The fleet did not start that change. Try again.`);
      return;
    }
    setOperations((current) => [result.value.id, ...current]);
    setDraft(null);
  };
  const start = (request: FleetOperationRequest) =>
    void act(startFleetOperation(client, coordinator, request));

  return (
    <section className="grid gap-4" aria-label={gt`Changes`}>
      <p className="text-sm text-muted-foreground">
        <T>
          How an agent's change reaches your fleet. Agents make every change on a branch; this
          decides whether it merges and deploys at once or waits for you. Saving asks for your
          approval on every host first.
        </T>
      </p>
      <div className="grid gap-2 rounded-lg border border-border/70 p-3">
        <ModeRow
          label={gt`Every kind of change`}
          mode={{ push: policy.push, deploy: policy.deploy }}
          disabled={pending}
          onChange={(mode) => setDraft(withDefaults(policy, mode))}
        />
        {POLICY_KINDS.map((kind) => (
          <ModeRow
            key={kind}
            label={kindLabel(gt, kind)}
            mode={effectiveMode(policy, kind)}
            disabled={pending}
            onChange={(mode) => setDraft(withKindMode(policy, kind, mode))}
          />
        ))}
      </div>
      {automatic.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          {gt`These deploy without asking you once an agent's change merges: ${{ kinds: automatic.map((kind) => kindLabel(gt, kind)).join(", ") }}.`}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-1.5">
        <Button
          size="sm"
          variant="outline"
          disabled={pending || !dirty}
          onClick={() => start({ kind: "policy.change", policy })}
        >
          <T>Save</T>
        </Button>
        <Button
          size="sm"
          variant="ghost-muted"
          disabled={pending || !dirty}
          onClick={() => setDraft(null)}
        >
          <T>Discard</T>
        </Button>
      </div>

      <div className="grid gap-2">
        <h3 className="text-sm font-medium text-foreground">
          <T>Deploys</T>
        </h3>
        <ul className="grid gap-1.5">
          {value.view.hosts.map(({ member, record: host }) => {
            const deployed = host?.change.lastDeploy;
            const revertable = deployed?.phase === "deployed" ? deployed.revision : undefined;
            return (
              <li
                key={member.environmentId}
                className="flex flex-wrap items-center justify-between gap-2 text-sm"
              >
                <span>
                  <span className="text-foreground">{member.name}</span>
                  <span className="ml-2 text-xs text-muted-foreground">
                    <DeployStatus report={deployed} />
                  </span>
                </span>
                {revertable ? (
                  <Button
                    size="sm"
                    variant="ghost-muted"
                    disabled={pending}
                    onClick={() =>
                      start({
                        kind: "config.change-request",
                        summary: gt`Revert ${{ revision: revertable }}`,
                        repair: {
                          kind: "settings.change",
                          subject: { environmentId: member.environmentId },
                          facts: { revert: revertable },
                          actions: ["fix-with-agent"],
                        },
                      })
                    }
                  >
                    <T>Revert</T>
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>

      {operations.map((operationId) => (
        <FleetOperationPanel
          key={operationId}
          coordinator={coordinator}
          operationId={operationId}
          members={value.members}
        />
      ))}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function ModeRow({
  label,
  mode,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly mode: { readonly push: ChangePush; readonly deploy: ChangeDeploy };
  readonly disabled: boolean;
  readonly onChange: (mode: { readonly push?: ChangePush; readonly deploy?: ChangeDeploy }) => void;
}) {
  const gt = useGT();
  const pushLabel = (push: ChangePush) =>
    push === "merge" ? gt`Merge into main` : gt`Open a pull request`;
  const deployLabel = (deploy: ChangeDeploy) =>
    deploy === "automatic" ? gt`Deploy at once` : gt`Ask me before deploying`;
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 text-sm"
      role="group"
      aria-label={label}
    >
      <span className="min-w-0 text-foreground">{label}</span>
      <span className="flex flex-wrap gap-1.5">
        <Select
          value={mode.push}
          disabled={disabled}
          onValueChange={(push) => push && onChange({ push: push as ChangePush })}
        >
          <SelectTrigger size="sm" aria-label={gt`How the change reaches main`} className="w-44">
            <SelectValue>{pushLabel(mode.push)}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="pull-request">{pushLabel("pull-request")}</SelectItem>
            <SelectItem value="merge">{pushLabel("merge")}</SelectItem>
          </SelectPopup>
        </Select>
        <Select
          value={mode.deploy}
          disabled={disabled}
          onValueChange={(deploy) => deploy && onChange({ deploy: deploy as ChangeDeploy })}
        >
          <SelectTrigger size="sm" aria-label={gt`When hosts apply it`} className="w-48">
            <SelectValue>{deployLabel(mode.deploy)}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="ask">{deployLabel("ask")}</SelectItem>
            <SelectItem value="automatic">{deployLabel("automatic")}</SelectItem>
          </SelectPopup>
        </Select>
      </span>
    </div>
  );
}

function DeployStatus({ report }: { readonly report: DeployReport | undefined }) {
  const gt = useGT();
  if (report === undefined) return gt`No deploy reported`;
  const revision = report.revision?.slice(0, 12) ?? gt`the latest change`;
  switch (report.phase) {
    case "deployed":
      return gt`Deployed ${{ revision }}`;
    case "failed":
      return report.detail
        ? gt`Deploy of ${{ revision }} failed: ${{ detail: report.detail }}`
        : gt`Deploy of ${{ revision }} failed`;
    case "deploying":
      return gt`Deploying ${{ revision }}`;
    case "awaiting-approval":
      return gt`${{ revision }} waits for your approval`;
    case "waiting-for-idle":
      return gt`${{ revision }} waits until the host is idle`;
    case "idle":
      return gt`Up to date`;
    case "not-configured":
      return gt`No deploy service on this host`;
  }
}

function kindLabel(gt: ReturnType<typeof useGT>, kind: string): string {
  switch (kind) {
    case "provider.version":
      return gt`Agent versions`;
    case "provider.missing":
      return gt`Missing agents`;
    case "provider.auth":
      return gt`Agent sign-in repairs`;
    case "provider.compat":
      return gt`Compatibility repairs`;
    case "agent.enable":
      return gt`Enabling agents`;
    case "agent.disable":
      return gt`Disabling agents`;
    case "agent.configure":
      return gt`Agent settings`;
    case "route.setup":
      return gt`Usage routes`;
    case "settings.change":
      return gt`Fleet settings`;
    case "server.version":
      return gt`Server versions`;
    case "client.version":
      return gt`App versions`;
    case "host.add":
      return gt`Adding hosts`;
    case "host.remove":
      return gt`Removing hosts`;
    case "config.change-request":
      return gt`Other configuration`;
    default:
      return kind;
  }
}
