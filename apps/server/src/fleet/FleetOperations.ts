/**
 * FleetOperations - any reachable host coordinates an operation: it stores per-host progress, carries
 * the owner's approval (or, in automatic mode, an agent's proposal) to every target and records each
 * answer. It acts on no authority of its own; every target checks the approval (trust design 3.2, 5).
 */
import {
  defaultInstanceIdForDriver,
  FleetError,
  FleetOperation,
  FleetOperationRequest,
  type EnvironmentId,
  type FleetOperationHost,
  type FleetOperationRespondInput,
  type FleetOperationStartInput,
  type OwnerProofSummary,
  type ProviderInstanceMutation,
  type RepairDescriptor,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as InstallationService from "../installation/InstallationService.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import { decodeFleetApproval, FleetApprovalPayload } from "./fleetApproval.ts";
import * as FleetChangePolicyStore from "./FleetChangePolicyStore.ts";
import { asksBeforeApplying } from "./fleetChangePolicy.ts";
import * as FleetCredentials from "./FleetCredentials.ts";
import * as FleetDelivery from "./FleetDelivery.ts";
import * as FleetMembership from "./FleetMembership.ts";
import type { FleetStepResult } from "./FleetLedger.ts";
import { aggregateOperationPhase } from "./fleetPhase.ts";
import { vetSettingsChange } from "./fleetSettingsVetting.ts";
import * as FleetStore from "./FleetStore.ts";
import * as FleetTransport from "./FleetTransport.ts";

const optionalHostAdd = Schema.decodeUnknownOption(FleetDelivery.HostAddBody);
const optionalGrant = Schema.decodeUnknownOption(FleetCredentials.CredentialGrant);

/** What the coordinator carries for an operation; stays on this host, never shown to clients. */
const Delivery = Schema.Union([
  Schema.TaggedStruct("approval", { approval: Schema.String }),
  Schema.TaggedStruct("proposal", { payload: FleetApprovalPayload }),
  Schema.TaggedStruct("awaiting-approval", { payload: FleetApprovalPayload }),
  /** A change the installation owns: kept for its agent, delivered to no host. */
  Schema.TaggedStruct("change-request", { approval: Schema.String }),
]);
type Delivery = typeof Delivery.Type;

const APPROVAL_INTERACTION = "approve";
const DELIVERY_CONCURRENCY = 8;
const UNANSWERED = FleetTransport.unreachable.detail;
const SETTINGS_KINDS: ReadonlySet<string> = new Set([
  "settings.change",
  "agent.enable",
  "agent.disable",
  "agent.configure",
  "route.setup",
]);

const storeFailure = (cause: FleetStore.FleetStoreError) =>
  new FleetError({ reason: "failed", detail: cause.message });
const invalid = (detail: string) => new FleetError({ reason: "invalid", detail });
const notFound = new FleetError({
  reason: "not-found",
  detail: "There is no fleet operation with this id.",
});

const decodeRequest = Schema.decodeUnknownOption(FleetOperationRequest);
const decodeHostAdd = Schema.decodeUnknownOption(FleetDelivery.HostAddBody);
const decodeSettingsChange = Schema.decodeUnknownEffect(FleetDelivery.SettingsChangeBody);

/** The request the approval's body states; the body, not the client's copy, is what hosts apply. */
export function requestFromApproval(
  payload: FleetApprovalPayload,
): Option.Option<FleetOperationRequest> {
  switch (payload.kind) {
    case "host.add":
      // The request shows the first added host until the contract carries `hosts` (w1-004).
      return decodeHostAdd(payload.body).pipe(
        Option.flatMap((body) =>
          decodeRequest({
            kind: "host.add",
            member: FleetMembership.publicMember(body.hosts[0]!),
          }),
        ),
      );
    case "agent.enable":
    case "agent.disable":
    case "agent.configure":
    case "settings.change":
    case "route.setup":
    case "host.remove":
    case "policy.change":
      return decodeRequest({ ...payload.body, kind: payload.kind });
    case "credential.propagate":
      // The grant as the request shows it: method and fingerprint, never the credential.
      return optionalGrant(payload.body).pipe(
        Option.flatMap((grant) =>
          decodeRequest({
            kind: "credential.propagate",
            instanceId: grant.instanceId,
            methodId: grant.methodId,
            ...(grant.fingerprint === undefined ? {} : { fingerprint: grant.fingerprint }),
            ...(grant.replacesLocal === undefined && grant.replacesAnyLocal !== true
              ? {}
              : { replace: true }),
          }),
        ),
      );
    default:
      return Option.none();
  }
}

const sameTargets = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  stableStringify([...left].toSorted()) === stableStringify([...right].toSorted());

export class FleetOperations extends Context.Service<
  FleetOperations,
  {
    readonly start: (input: FleetOperationStartInput) => Effect.Effect<FleetOperation, FleetError>;
    /** An agent's change: applied at once where the policy is automatic, otherwise asked first. */
    readonly propose: (input: {
      readonly payload: FleetApprovalPayload;
      readonly summary: string;
    }) => Effect.Effect<FleetOperation, FleetError>;
    readonly get: (operationId: string) => Effect.Effect<FleetOperation, FleetError>;
    /** The current state, then every change until the operation settles. */
    readonly subscribe: (operationId: string) => Stream.Stream<FleetOperation, FleetError>;
    readonly respond: (
      input: FleetOperationRespondInput,
    ) => Effect.Effect<FleetOperation, FleetError>;
    readonly cancel: (operationId: string) => Effect.Effect<FleetOperation, FleetError>;
    /** Delivers again whatever a restart or an unreachable host left undelivered. */
    readonly resume: Effect.Effect<void, FleetError>;
  }
>()("t3/fleet/FleetOperations") {}

export const make = Effect.gen(function* () {
  const store = yield* FleetStore.FleetStore;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const delivery = yield* FleetDelivery.FleetDelivery;
  const credentials = yield* FleetCredentials.FleetCredentials;
  const transport = yield* FleetTransport.FleetTransport;
  const settings = yield* ServerSettings.ServerSettingsService;
  const managedPolicy = yield* ManagedPolicy.ManagedPolicy;
  const installation = yield* InstallationService.InstallationService;
  const policies = yield* FleetChangePolicyStore.FleetChangePolicyStore;
  const serviceScope = yield* Effect.scope;
  const updates = yield* PubSub.unbounded<FleetOperation>();
  const lock = yield* Semaphore.make(1);

  const read = Effect.fn("FleetOperations.read")(function* (operationId: string) {
    return yield* store
      .read("operations", operationId, FleetOperation)
      .pipe(Effect.mapError(storeFailure));
  });

  const readDelivery = Effect.fn("FleetOperations.readDelivery")(function* (operationId: string) {
    return yield* store
      .read("deliveries", operationId, Delivery)
      .pipe(Effect.mapError(storeFailure));
  });

  const writeDelivery = Effect.fn("FleetOperations.writeDelivery")(function* (
    operationId: string,
    value: Delivery,
  ) {
    yield* store
      .write("deliveries", operationId, Delivery, value)
      .pipe(Effect.mapError(storeFailure));
  });

  const save = Effect.fn("FleetOperations.save")(function* (operation: FleetOperation) {
    yield* store
      .write("operations", operation.id, FleetOperation, operation)
      .pipe(Effect.mapError(storeFailure));
    yield* PubSub.publish(updates, operation);
    return operation;
  });

  /** Read-modify-write; the phase always follows the hosts unless the operation was cancelled. */
  const update = Effect.fn("FleetOperations.update")(function* (
    operationId: string,
    change: (operation: FleetOperation) => FleetOperation,
  ) {
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* read(operationId);
        if (Option.isNone(current)) return yield* notFound;
        const next = change(current.value);
        return yield* save({
          ...next,
          phase:
            next.phase === "cancelled"
              ? "cancelled"
              : aggregateOperationPhase(
                  Object.values(next.hosts).map((host) => host.phase),
                  false,
                ),
        });
      }),
    );
  });

  const setHost = (operationId: string, target: EnvironmentId, host: FleetOperationHost) =>
    update(operationId, (operation) =>
      operation.phase === "cancelled" && host.phase === "running"
        ? operation
        : { ...operation, hosts: { ...operation.hosts, [target]: host } },
    );

  const deliverTo = Effect.fn("FleetOperations.deliverTo")(function* (
    target: EnvironmentId,
    message: FleetTransport.FleetDeliveryMessage,
  ) {
    const self = yield* environment.getEnvironmentId;
    if (target !== self) return yield* transport.deliver(target, message);
    return yield* delivery.deliver(
      message._tag === "approval"
        ? message
        : { _tag: "proposal", payload: message.payload, from: self },
    );
  });

  const hostFromAnswer = (answer: FleetStepResult): FleetOperationHost => ({
    phase: answer.phase,
    ...(answer.reason === undefined ? {} : { reason: answer.reason }),
    ...(answer.detail === undefined ? {} : { detail: answer.detail }),
  });

  const awaitingDelivery = (host: FleetOperationHost) =>
    host.phase === "pending" ||
    host.phase === "running" ||
    (host.phase === "failed" && host.detail === UNANSWERED);

  /**
   * A `host.add` goes to the coordinator first, which pins every host from the statement and so
   * can reach them; then to the hosts it admits, so members that offer them credentials find the
   * grants in place. The coordinator seals a credential it holds to each recipient (7.4).
   */
  const deliveryPlan = (message: FleetTransport.FleetDeliveryMessage, self: EnvironmentId) => {
    const payload =
      message._tag === "approval"
        ? Option.map(decodeFleetApproval(message.approval), (decoded) => decoded.payload)
        : Option.some(message.payload);
    const joining = new Set(
      Option.isSome(payload) && payload.value.kind === "host.add"
        ? Option.match(optionalHostAdd(payload.value.body), {
            onNone: () => [],
            onSome: (body) => body.hosts.map((host) => host.environmentId),
          })
        : [],
    );
    const grant =
      Option.isSome(payload) && payload.value.kind === "credential.propagate"
        ? optionalGrant(payload.value.body)
        : Option.none<FleetCredentials.CredentialGrant>();
    const messageFor = Effect.fn("FleetOperations.messageFor")(function* (target: EnvironmentId) {
      if (message._tag !== "approval" || Option.isNone(grant)) return message;
      const envelope = yield* credentials
        .sealFor(grant.value, target)
        .pipe(Effect.orElseSucceed(() => Option.none<string>()));
      return Option.isNone(envelope) ? message : { ...message, envelope: envelope.value };
    });
    const first = (target: EnvironmentId) => joining.size > 0 && target === self;
    const groups = (targets: ReadonlyArray<EnvironmentId>) =>
      [
        targets.filter(first),
        targets.filter((target) => !first(target) && joining.has(target)),
        targets.filter((target) => !first(target) && !joining.has(target)),
      ].filter((group) => group.length > 0);
    const admits = (target: EnvironmentId) => joining.has(target);
    return { messageFor, groups, admits };
  };

  /** Delivers to every target still waiting, at most a few at a time. */
  const run = Effect.fn("FleetOperations.run")(function* (
    operationId: string,
    message: FleetTransport.FleetDeliveryMessage,
  ) {
    const operation = yield* read(operationId);
    if (Option.isNone(operation) || operation.value.phase === "cancelled") return;
    const targets = Object.entries(operation.value.hosts)
      .filter(([, host]) => awaitingDelivery(host))
      .map(([target]) => target as EnvironmentId);
    const self = yield* environment.getEnvironmentId;
    const plan = deliveryPlan(message, self);
    for (const group of plan.groups(targets)) {
      yield* Effect.forEach(
        group,
        (target) =>
          setHost(operationId, target, { phase: "running" }).pipe(
            Effect.andThen(plan.messageFor(target)),
            Effect.flatMap((targeted) => deliverTo(target, targeted)),
            // A host just admitted holds its grants now; hand it what this host holds (7.3).
            Effect.tap((answer) =>
              answer.phase === "succeeded" && target !== self && plan.admits(target)
                ? credentials.offerTo(target).pipe(Effect.ignore({ log: true }))
                : Effect.void,
            ),
            Effect.map(hostFromAnswer),
            Effect.catchTags({
              FleetError: (error) =>
                Effect.succeed<FleetOperationHost>({ phase: "failed", detail: error.detail }),
            }),
            Effect.flatMap((host) => setHost(operationId, target, host)),
            Effect.ignore({ log: true }),
          ),
        { concurrency: DELIVERY_CONCURRENCY, discard: true },
      );
    }
  });

  const fork = (operationId: string, message: FleetTransport.FleetDeliveryMessage) =>
    run(operationId, message).pipe(
      Effect.ignore({ log: true }),
      Effect.forkIn(serviceScope),
      Effect.asVoid,
    );

  const create = Effect.fn("FleetOperations.create")(function* (input: {
    readonly payload: FleetApprovalPayload;
    readonly kind: FleetOperation["kind"];
    readonly request: FleetOperationRequest;
    readonly requestedBy: OwnerProofSummary;
    readonly host: FleetOperationHost;
    readonly delivery: Delivery;
  }) {
    const operation: FleetOperation = {
      id: input.payload.id,
      kind: input.kind,
      request: input.request,
      requestedBy: input.requestedBy,
      createdAt: DateTime.formatIso(yield* DateTime.now),
      coordinator: yield* environment.getEnvironmentId,
      hosts: Object.fromEntries(
        input.payload.targets.map((target) => [target, input.host] as const),
      ),
      phase: "running",
    };
    yield* writeDelivery(operation.id, input.delivery);
    return yield* lock.withPermits(1)(save(operation));
  });

  /** The settings write a change amounts to here, for the dry run against this host's policy. */
  const settingsWriteFor = Effect.fn("FleetOperations.settingsWriteFor")(function* (
    request: FleetOperationRequest,
  ) {
    const current = yield* settings.getSettings;
    const upsert = (
      instanceId: ProviderInstanceMutation["instanceId"],
      instance: Extract<ProviderInstanceMutation, { operation: "upsert" }>["instance"],
    ): ProviderInstanceMutation => ({ operation: "upsert", instanceId, instance });
    switch (request.kind) {
      case "settings.change": {
        const patch = yield* decodeSettingsChange(request);
        return { current, patch: patch.patch, mutation: patch.providerInstanceMutation };
      }
      case "agent.enable": {
        const instanceId = request.instanceId ?? defaultInstanceIdForDriver(request.driver);
        const existing = current.providerInstances[instanceId];
        return {
          current,
          patch: {} as ServerSettingsPatch,
          mutation: upsert(instanceId, {
            ...(existing ?? { driver: request.driver }),
            ...request.instance,
            enabled: true,
          }),
        };
      }
      case "agent.disable": {
        const existing = current.providerInstances[request.instanceId];
        if (existing === undefined) return undefined;
        return {
          current,
          patch: {} as ServerSettingsPatch,
          mutation: upsert(request.instanceId, { ...existing, enabled: false }),
        };
      }
      case "agent.configure":
        return {
          current,
          patch: {} as ServerSettingsPatch,
          mutation: upsert(request.instanceId, request.instance),
        };
      case "route.setup": {
        const existing = current.providerInstances[request.instanceId];
        if (existing === undefined || request.makeDefault !== true) return undefined;
        return {
          current,
          patch: {} as ServerSettingsPatch,
          mutation: upsert(
            request.instanceId,
            FleetDelivery.withDefaultRoute(existing, request.routeId),
          ),
        };
      }
      default:
        return undefined;
    }
  });

  /** A change this installation's policy would refuse becomes a request to its agent. */
  const refusedByInstallation = Effect.fn("FleetOperations.refusedByInstallation")(function* (
    request: FleetOperationRequest,
  ) {
    if (!SETTINGS_KINDS.has(request.kind)) return Option.none<string>();
    const write = yield* settingsWriteFor(request).pipe(Effect.orElseSucceed(() => undefined));
    if (write === undefined) return Option.none<string>();
    const vetting = vetSettingsChange({
      policy: managedPolicy,
      current: write.current,
      patch: write.patch,
      providerInstanceMutation: write.mutation,
    });
    return vetting._tag === "Refused" ? Option.some(vetting.path) : Option.none<string>();
  });

  const repairFor = Effect.fn("FleetOperations.repairFor")(function* (
    request: FleetOperationRequest,
    managedPath: string,
  ) {
    const self = yield* environment.getEnvironmentId;
    const subject =
      request.kind === "agent.enable"
        ? { environmentId: self, driver: request.driver }
        : request.kind === "agent.disable" ||
            request.kind === "agent.configure" ||
            request.kind === "route.setup"
          ? { environmentId: self, instanceId: request.instanceId }
          : { environmentId: self };
    return {
      kind: request.kind as RepairDescriptor["kind"],
      subject,
      facts: { managed: managedPath },
      actions: ["fix-with-agent"],
    } satisfies RepairDescriptor;
  });

  const start = Effect.fn("FleetOperations.start")(function* (input: FleetOperationStartInput) {
    const decoded = decodeFleetApproval(input.proof.approval);
    if (Option.isNone(decoded)) return yield* invalid("The owner approval is not valid.");
    const { payload, keyId } = decoded.value;
    if (payload.kind !== input.request.kind) {
      return yield* invalid("The approval is for a different change.");
    }
    if (input.hosts !== undefined && !sameTargets(input.hosts, payload.targets)) {
      return yield* invalid("The approval names different hosts.");
    }
    const request = requestFromApproval(payload);
    if (Option.isNone(request)) {
      return yield* invalid("This host does not coordinate that kind of change yet.");
    }
    const existing = yield* read(payload.id);
    if (Option.isSome(existing)) {
      // Starting the same approval again retries the hosts that did not answer.
      const retried = yield* update(payload.id, (current) => ({
        ...current,
        hosts: Object.fromEntries(
          Object.entries(current.hosts).map(([target, row]) => [
            target,
            awaitingDelivery(row) ? { phase: "pending" } : row,
          ]),
        ),
      }));
      yield* fork(payload.id, { _tag: "approval", approval: input.proof.approval });
      return retried;
    }
    const requestedBy: OwnerProofSummary = {
      approver: keyId,
      ...(payload.exp === undefined
        ? {}
        : { expiresAt: DateTime.formatIso(DateTime.makeUnsafe(payload.exp * 1_000)) }),
    };
    const managed = yield* refusedByInstallation(request.value);
    if (Option.isSome(managed)) {
      return yield* create({
        payload,
        kind: "config.change-request",
        request: {
          kind: "config.change-request",
          repair: yield* repairFor(request.value, managed.value),
          summary: "The installation owns this setting, so its agent changes the configuration.",
        },
        requestedBy,
        host: {
          phase: "pending",
          detail: "Waiting for the installation's configuration to change.",
        },
        delivery: { _tag: "change-request", approval: input.proof.approval },
      });
    }
    const operation = yield* create({
      payload,
      kind: request.value.kind,
      request: request.value,
      requestedBy,
      host: { phase: "pending" },
      delivery: { _tag: "approval", approval: input.proof.approval },
    });
    yield* fork(operation.id, { _tag: "approval", approval: input.proof.approval });
    return operation;
  });

  const propose = Effect.fn("FleetOperations.propose")(function* (input: {
    readonly payload: FleetApprovalPayload;
    readonly summary: string;
  }) {
    const existing = yield* read(input.payload.id);
    if (Option.isSome(existing)) return existing.value;
    const request = requestFromApproval(input.payload);
    if (Option.isNone(request)) {
      return yield* invalid("This host does not coordinate that kind of change yet.");
    }
    const ownership = yield* installation.read.pipe(
      Effect.map((snapshot) => snapshot.configOwnership),
      Effect.orElseSucceed(() => "declared" as const),
    );
    const automatic =
      FleetDelivery.AUTOMATIC_ELIGIBLE.has(input.payload.kind) &&
      ownership === "app-owned" &&
      !asksBeforeApplying(yield* policies.effective, input.payload.kind);
    if (automatic) {
      const operation = yield* create({
        payload: input.payload,
        kind: request.value.kind,
        request: request.value,
        requestedBy: {},
        host: { phase: "pending" },
        delivery: { _tag: "proposal", payload: input.payload },
      });
      yield* fork(operation.id, { _tag: "proposal", payload: input.payload });
      return operation;
    }
    return yield* create({
      payload: input.payload,
      kind: request.value.kind,
      request: request.value,
      requestedBy: {},
      host: {
        phase: "needs-user",
        interaction: { type: "approval", id: APPROVAL_INTERACTION, summary: input.summary },
      },
      delivery: { _tag: "awaiting-approval", payload: input.payload },
    });
  });

  const get = Effect.fn("FleetOperations.get")(function* (operationId: string) {
    const operation = yield* read(operationId);
    if (Option.isNone(operation)) return yield* notFound;
    return operation.value;
  });

  const respond = Effect.fn("FleetOperations.respond")(function* (
    input: FleetOperationRespondInput,
  ) {
    const operation = yield* get(input.operationId);
    const pending = yield* readDelivery(input.operationId);
    const host = operation.hosts[input.environmentId];
    if (
      Option.isNone(pending) ||
      pending.value._tag !== "awaiting-approval" ||
      host?.phase !== "needs-user" ||
      host.interaction?.type !== "approval" ||
      host.interaction.id !== input.interactionId ||
      input.response.type !== "approval"
    ) {
      return yield* invalid("That host is not waiting for this answer.");
    }
    if (!input.response.approved) {
      return yield* update(operation.id, (current) => ({
        ...current,
        phase: "cancelled",
        hosts: Object.fromEntries(
          Object.entries(current.hosts).map(([target, row]) => [
            target,
            row.phase === "needs-user" ? { phase: "skipped", detail: "The owner declined." } : row,
          ]),
        ),
      }));
    }
    const proposed = pending.value.payload;
    const approval = input.proof?.approval;
    const decoded = approval === undefined ? Option.none() : decodeFleetApproval(approval);
    if (
      approval === undefined ||
      Option.isNone(decoded) ||
      decoded.value.payload.id !== proposed.id ||
      decoded.value.payload.kind !== proposed.kind ||
      !sameTargets(decoded.value.payload.targets, proposed.targets) ||
      stableStringify(decoded.value.payload.body) !== stableStringify(proposed.body)
    ) {
      return yield* invalid("Approving needs the owner's signed approval of this exact change.");
    }
    yield* writeDelivery(operation.id, { _tag: "approval", approval });
    const next = yield* update(operation.id, (current) => ({
      ...current,
      requestedBy: {
        approver: decoded.value.keyId,
        ...(decoded.value.payload.exp === undefined
          ? {}
          : {
              expiresAt: DateTime.formatIso(DateTime.makeUnsafe(decoded.value.payload.exp * 1_000)),
            }),
      },
      hosts: Object.fromEntries(
        Object.entries(current.hosts).map(([target, row]) => [
          target,
          row.phase === "needs-user" ? { phase: "pending" } : row,
        ]),
      ),
    }));
    yield* fork(operation.id, { _tag: "approval", approval });
    return next;
  });

  const cancel = Effect.fn("FleetOperations.cancel")(function* (operationId: string) {
    yield* get(operationId);
    return yield* update(operationId, (current) =>
      current.phase !== "running"
        ? current
        : {
            ...current,
            phase: "cancelled",
            hosts: Object.fromEntries(
              Object.entries(current.hosts).map(([target, row]) => [
                target,
                row.phase === "pending" || row.phase === "needs-user"
                  ? { phase: "skipped", detail: "The operation was cancelled." }
                  : row,
              ]),
            ),
          },
    );
  });

  const subscribe = (operationId: string) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const live = yield* PubSub.subscribe(updates);
        const first = yield* get(operationId);
        return Stream.concat(
          Stream.make(first),
          Stream.fromSubscription(live).pipe(
            Stream.filter((operation) => operation.id === operationId),
          ),
        ).pipe(Stream.takeUntil((operation) => operation.phase !== "running"));
      }),
    );

  const resume = Effect.gen(function* () {
    const operations = yield* store
      .list("operations", FleetOperation)
      .pipe(Effect.mapError(storeFailure));
    yield* Effect.forEach(
      operations.filter((operation) => operation.phase !== "cancelled"),
      (operation) =>
        readDelivery(operation.id).pipe(
          Effect.flatMap((message) =>
            Option.isNone(message) || !Object.values(operation.hosts).some(awaitingDelivery)
              ? Effect.void
              : message.value._tag === "approval"
                ? fork(operation.id, message.value)
                : message.value._tag === "proposal"
                  ? fork(operation.id, message.value)
                  : Effect.void,
          ),
        ),
      { discard: true },
    );
  }).pipe(Effect.withSpan("FleetOperations.resume"));

  return FleetOperations.of({ start, propose, get, subscribe, respond, cancel, resume });
});

export const layer = Layer.effect(FleetOperations, make);
