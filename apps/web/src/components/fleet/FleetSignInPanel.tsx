import type {
  EnvironmentId,
  FleetError,
  ProviderAuthResponse,
  ProviderAuthState,
  ProviderInstanceId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { FleetAuthStep } from "./FleetAuthStep";
import { useFleetClient, type FleetClient } from "./fleetClient";
import { signInModel } from "./fleetModels";
import { runFleet, useFleetAtom } from "./fleetRun";
import { availableSignInMethods, signInStep } from "./fleetSignIn.logic";

/**
 * Split sign-in: the host runs the provider's sign-in, this device opens its pages and sends back
 * what the user types. Host and device may differ.
 */
export function FleetSignInPanel({
  environmentId,
  instanceId,
  providerLabel,
  hostLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly providerLabel: string;
  readonly hostLabel: string;
}) {
  const client = useFleetClient();
  if (client === null) return null;
  return (
    <SignInWithClient
      client={client}
      environmentId={environmentId}
      instanceId={instanceId}
      providerLabel={providerLabel}
      hostLabel={hostLabel}
    />
  );
}

function SignInWithClient({
  client,
  environmentId,
  instanceId,
  providerLabel,
  hostLabel,
}: {
  readonly client: FleetClient;
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly providerLabel: string;
  readonly hostLabel: string;
}) {
  const gt = useGT();
  const { signIn, state: stateAtom } = signInModel(client, environmentId, instanceId);
  const { value: state, error: streamError } = useFleetAtom(stateAtom);
  const [methodId, setMethodId] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const methods = availableSignInMethods(state?.methods, client.platform);
  const step = signInStep(state, client.platform);
  const failure = gt`Sign-in did not finish. Try again.`;

  // A page that redirects to this device: its listener hands the result to the host.
  const captureIfAsked = async (next: ProviderAuthState) => {
    const captured = signInStep(next, client.platform);
    const capture = client.platform.captureLoopback;
    if (captured.kind !== "interaction" || !captured.capture || capture === undefined) return;
    if (captured.interaction.type !== "browser") return;
    const result = await runFleet(
      capture(captured.interaction.url).pipe(Effect.flatMap((url) => signIn.complete(url))),
    );
    if (!result.ok) setError(result.message ?? failure);
  };

  const act = async (effect: Effect.Effect<ProviderAuthState, FleetError>) => {
    if (pending) return;
    setPending(true);
    setError(null);
    const result = await runFleet(effect);
    setPending(false);
    if (!result.ok) {
      setError(result.message ?? failure);
      return;
    }
    await captureIfAsked(result.value);
  };

  const start = () => {
    client.reserveTab?.();
    void act(signIn.start(methods.some((method) => method.id === methodId) ? methodId : undefined));
  };
  const respond = (interactionId: string) => (response: ProviderAuthResponse) => {
    client.reserveTab?.();
    void act(signIn.respond(interactionId, response));
  };
  const open = (url: string) => {
    client.reserveTab?.();
    void runFleet(client.platform.openUrl(url));
  };

  const active = step.kind === "working" || step.kind === "interaction";
  return (
    <section className="grid gap-3 rounded-lg border border-border/70 p-3" aria-label={gt`Sign in`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-foreground">
          {gt`${{ provider: providerLabel }} on ${{ host: hostLabel }}`}
        </p>
        <p role="status" className="text-xs text-muted-foreground">
          {step.kind === "succeeded"
            ? gt`Signed in`
            : step.kind === "working"
              ? gt`Signing in…`
              : step.kind === "interaction"
                ? gt`Waiting for you`
                : gt`Not signed in`}
        </p>
      </div>
      {step.kind === "interaction" ? (
        <FleetAuthStep
          interaction={step.interaction}
          capture={step.capture}
          pasteCallback={step.pasteCallback}
          disabled={pending}
          onOpen={open}
          onRespond={respond(step.interaction.id)}
          onCallback={(url) => void act(signIn.complete(url))}
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        {!active && methods.length > 1 ? (
          <Select value={methodId} onValueChange={(value) => setMethodId(value ?? "")}>
            <SelectTrigger size="sm" aria-label={gt`Sign-in method`} className="w-48">
              <SelectValue>
                {methods.find((method) => method.id === methodId)?.name ?? methods[0]?.name}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {methods.map((method) => (
                <SelectItem key={method.id} value={method.id}>
                  {method.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : null}
        {active && state?.flowId ? (
          <Button
            size="sm"
            variant="ghost-muted"
            disabled={pending}
            onClick={() => void act(signIn.cancel(state.flowId!))}
          >
            <T>Cancel</T>
          </Button>
        ) : (
          <Button size="sm" variant="outline" disabled={pending} onClick={start}>
            {step.kind === "succeeded" ? gt`Sign in again` : gt`Sign in`}
          </Button>
        )}
      </div>
      {step.kind === "failed" || error || streamError ? (
        <p role="alert" className="text-xs text-destructive">
          {error ?? streamError ?? (step.kind === "failed" ? (step.message ?? failure) : failure)}
        </p>
      ) : null}
    </section>
  );
}
