import {
  FleetError,
  type CredentialScope,
  type EnvironmentId,
  type FleetHostProvider,
  type FleetOperation,
  type FleetOperationStartInput,
  type FleetRepairPrepareResult,
  type ProviderAuthCompleteInput,
  type ProviderAuthInteraction,
  type ProviderAuthRespondInput,
  type ProviderAuthStartInput,
  type ProviderAuthState,
  type ProviderBurnRoute,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import {
  FAKE_FLEET_ALPHA,
  FAKE_FLEET_AUTH_INTERACTIONS,
  FAKE_FLEET_HOST_RECORDS,
  FAKE_FLEET_MEMBERS,
  FAKE_FLEET_OPERATIONS,
  cancelFakeFleetOperation,
  respondFakeFleetOperation,
  startFakeFleetOperation,
} from "@t3tools/shared/fleetFixtures";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type { FleetRpc } from "../index.ts";

const notFound = (detail: string) => new FleetError({ reason: "not-found", detail });
const invalid = (detail: string) => new FleetError({ reason: "invalid", detail });

const findProvider = (environmentId: EnvironmentId, instanceId: ProviderInstanceId) =>
  FAKE_FLEET_HOST_RECORDS.find((record) => record.environmentId === environmentId)?.providers.find(
    (provider) => provider.instanceId === instanceId,
  );

const burnRoute = (
  route: NonNullable<FleetHostProvider["routes"]>[number],
  credentialScope: CredentialScope,
): ProviderBurnRoute => ({
  id: route.id,
  kind: route.id === "plan" || route.id === "included-api" ? route.id : "payg",
  label: route.id,
  windowIds: [],
  setup: { state: route.setupState },
  credentialScope,
  selectable: route.setupState === "ready",
});

const idle = (instanceId: ProviderInstanceId): ProviderAuthState => ({
  instanceId,
  phase: "idle",
  flowId: null,
  authorizationUrl: null,
  expiresAt: null,
  message: null,
  interaction: null,
});

// Past the flow's last step the sign-in has succeeded.
const showStep = (
  state: ProviderAuthState,
  interaction: ProviderAuthInteraction | undefined,
): ProviderAuthState => ({
  ...state,
  phase: interaction === undefined ? "succeeded" : "waiting",
  authorizationUrl: interaction?.type === "browser" ? interaction.url : null,
  interaction: interaction ?? null,
});

const authKey = (environmentId: EnvironmentId, instanceId: ProviderInstanceId) =>
  JSON.stringify([environmentId, instanceId]);

/**
 * A `FleetRpc` over the scripted fleet in `@t3tools/shared/fleetFixtures`. Each run starts from the
 * seeded operations; sign-ins walk `FAKE_FLEET_AUTH_INTERACTIONS`, one step per answer.
 */
export const makeFakeFleetRpc: Effect.Effect<FleetRpc> = Effect.gen(function* () {
  const operations = new Map<string, SubscriptionRef.SubscriptionRef<FleetOperation>>();
  for (const operation of FAKE_FLEET_OPERATIONS) {
    operations.set(operation.id, yield* SubscriptionRef.make(operation));
  }
  const signIns = new Map<string, SubscriptionRef.SubscriptionRef<ProviderAuthState>>();
  for (const record of FAKE_FLEET_HOST_RECORDS) {
    for (const provider of record.providers) {
      signIns.set(
        authKey(record.environmentId, provider.instanceId),
        yield* SubscriptionRef.make(idle(provider.instanceId)),
      );
    }
  }
  const scripts = new Map<string, ReadonlyArray<ProviderAuthInteraction>>();
  let startedOperations = 0;
  let startedFlows = 0;

  const operationRef = (operationId: string) => {
    const ref = operations.get(operationId);
    return ref === undefined
      ? Effect.fail(notFound("There is no fleet operation with this id."))
      : Effect.succeed(ref);
  };
  const signInRef = (environmentId: EnvironmentId, instanceId: ProviderInstanceId) => {
    const ref = signIns.get(authKey(environmentId, instanceId));
    return ref === undefined
      ? Effect.fail(notFound("That host has no such provider."))
      : Effect.succeed(ref);
  };

  const rpc: FleetRpc = {
    members: () => Effect.succeed({ members: FAKE_FLEET_MEMBERS }),
    hostRecord: (_environmentId, input) => {
      const environmentId = input.environmentId ?? FAKE_FLEET_ALPHA;
      const record = FAKE_FLEET_HOST_RECORDS.find(
        (candidate) => candidate.environmentId === environmentId,
      );
      return record === undefined
        ? Effect.fail(notFound("That host is not a fleet member."))
        : Effect.succeed(record);
    },
    startOperation: Effect.fn("FakeFleetRpc.startOperation")(function* (
      _environmentId: EnvironmentId,
      input: FleetOperationStartInput,
    ) {
      startedOperations += 1;
      const operation = startFakeFleetOperation(
        `fake-op-${startedOperations}`,
        input,
        DateTime.formatIso(yield* DateTime.now),
      );
      operations.set(operation.id, yield* SubscriptionRef.make(operation));
      return operation;
    }),
    operation: (_environmentId, input) =>
      Stream.unwrap(Effect.map(operationRef(input.operationId), SubscriptionRef.changes)),
    respondOperation: (_environmentId, input) =>
      Effect.flatMap(operationRef(input.operationId), (ref) =>
        SubscriptionRef.modifyEffect(ref, (operation) => {
          const next = respondFakeFleetOperation(operation, input);
          return next === undefined
            ? Effect.fail(invalid("That host is not waiting for this answer."))
            : Effect.succeed([next, next] as const);
        }),
      ),
    cancelOperation: (_environmentId, input) =>
      Effect.flatMap(operationRef(input.operationId), (ref) =>
        SubscriptionRef.updateAndGet(ref, cancelFakeFleetOperation),
      ),
    prepareRepair: (environmentId, input) => {
      const packet: FleetRepairPrepareResult = {
        prompt: `Read the attached repair packet and fix the ${input.descriptor.kind} problem it describes.`,
        context: { version: 1, records: [] },
        suggestedModelSelection: null,
        projectRef: { kind: "scratch", environmentId },
        outputSchema: {
          type: "object",
          properties: { outcome: { type: "string", enum: ["fixed", "proposed", "diagnosed"] } },
          required: ["outcome"],
        },
      };
      return Effect.succeed(packet);
    },
    registerApprovalKey: () => Effect.succeed({ keyId: "fake-key-1" }),
    providerAuth: {
      state: (environmentId, instanceId) =>
        Stream.unwrap(Effect.map(signInRef(environmentId, instanceId), SubscriptionRef.changes)),
      start: Effect.fn("FakeFleetRpc.providerAuth.start")(function* (
        environmentId: EnvironmentId,
        input: ProviderAuthStartInput,
      ) {
        const ref = yield* signInRef(environmentId, input.instanceId);
        const kinds = input.interactionKinds;
        // Only kinds the client renders; a client that lists none is older and never gets `code`.
        const script = FAKE_FLEET_AUTH_INTERACTIONS.filter((interaction) =>
          kinds === undefined ? interaction.type !== "code" : kinds.includes(interaction.type),
        );
        startedFlows += 1;
        const flowId = `fake-flow-${startedFlows}`;
        scripts.set(flowId, script);
        const state = showStep({ ...idle(input.instanceId), flowId }, script[0]);
        yield* SubscriptionRef.set(ref, state);
        return state;
      }),
      respond: Effect.fn("FakeFleetRpc.providerAuth.respond")(function* (
        environmentId: EnvironmentId,
        input: ProviderAuthRespondInput,
      ) {
        const ref = yield* signInRef(environmentId, input.instanceId);
        return yield* SubscriptionRef.modifyEffect(ref, (current) => {
          const script = scripts.get(input.flowId) ?? [];
          const step = script.findIndex((interaction) => interaction.id === input.interactionId);
          if (
            current.flowId !== input.flowId ||
            current.interaction?.id !== input.interactionId ||
            step < 0
          ) {
            return Effect.fail(invalid("This sign-in is not waiting for that answer."));
          }
          const next = showStep(current, script[step + 1]);
          return Effect.succeed([next, next] as const);
        });
      }),
      cancel: (environmentId, input) =>
        Effect.flatMap(signInRef(environmentId, input.instanceId), (ref) =>
          SubscriptionRef.modifyEffect(ref, (current) => {
            if (current.flowId !== input.flowId) {
              return Effect.fail(invalid("No sign-in with this flow is running."));
            }
            const next: ProviderAuthState =
              current.phase === "waiting"
                ? { ...current, phase: "cancelled", authorizationUrl: null, interaction: null }
                : current;
            return Effect.succeed([next, next] as const);
          }),
        ),
      // A captured loopback callback finishes the flow, as the host's own callback route would.
      complete: Effect.fn("FakeFleetRpc.providerAuth.complete")(function* (
        environmentId: EnvironmentId,
        input: ProviderAuthCompleteInput,
      ) {
        const ref = yield* signInRef(environmentId, input.instanceId);
        return yield* SubscriptionRef.modifyEffect(ref, (current) => {
          if (current.flowId !== input.flowId || current.phase !== "waiting") {
            return Effect.fail(invalid("No sign-in with this flow is waiting."));
          }
          const next = showStep(current, undefined);
          return Effect.succeed([next, next] as const);
        });
      }),
    },
    burnRoutes: (environmentId, instanceId) => {
      const provider = findProvider(environmentId, instanceId);
      return provider === undefined
        ? Stream.fail(notFound("That host has no such provider."))
        : Stream.succeed(
            (provider.routes ?? []).map((route) =>
              burnRoute(route, provider.auth.scope ?? "per-host"),
            ),
          );
    },
  };
  return rpc;
});
