import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderInstanceId,
  type FleetOperation,
  type FleetOperationHost,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as InstallationService from "../installation/InstallationService.ts";
import * as RepairService from "../repair/RepairService.ts";
import { makeTestHost, onHost } from "./fleet.testkit.ts";
import * as FleetService from "./FleetService.ts";
import { InProcessFleetNetwork } from "./FleetTransport.ts";

const fakes = Layer.mergeAll(
  FleetService.layerFake,
  InstallationService.layerFake,
  RepairService.layerFake,
);

const proof = { approval: "fake-approval" };

const waiting = (operation: FleetOperation) =>
  Object.entries(operation.hosts).find(
    (entry): entry is [string, FleetOperationHost & { interaction: object }] =>
      entry[1].interaction !== undefined,
  );

describe("fleet fakes (T3CODE_FLEET_FAKES=1)", () => {
  it.effect("answer every fleet call from the scripted three-host fleet", () =>
    Effect.gen(function* () {
      const fleet = yield* FleetService.FleetService;
      const { members } = yield* fleet.members;
      assert.strictEqual(members.length, 3);

      const own = yield* fleet.hostRecord({});
      assert.strictEqual(own.environmentId, members[0]!.environmentId);
      const statuses = new Set<string>();
      for (const member of members) {
        const record = yield* fleet.hostRecord({ environmentId: member.environmentId });
        for (const provider of record.providers) statuses.add(provider.auth.status);
      }
      assert.deepStrictEqual([...statuses].toSorted(), [
        "authenticated",
        "unauthenticated",
        "unknown",
      ]);

      const partial = yield* fleet
        .subscribeOperation({ operationId: "fake-op-partial" }, "session")
        .pipe(Stream.take(1), Stream.runHead);
      assert.strictEqual(partial._tag === "Some" ? partial.value.phase : undefined, "partial");
      const running = yield* fleet
        .subscribeOperation({ operationId: "fake-op-running" }, "session")
        .pipe(Stream.take(1), Stream.runHead);
      assert.strictEqual(running._tag === "Some" ? running.value.phase : undefined, "running");

      const installation = yield* (yield* InstallationService.InstallationService).read;
      assert.isTrue(installation.declarationTrusted);

      const repair = yield* (yield* RepairService.RepairService).prepare(
        {
          descriptor: {
            kind: "provider.version",
            subject: {},
            facts: {},
            actions: ["fix-with-agent"],
          },
          scope: "fleet",
        },
        "session",
      );
      assert.strictEqual(repair.context.records.length, 1);
    }).pipe(Effect.provide(fakes)),
  );

  it.effect("walks a replicated sign-in through every interaction kind, code included", () =>
    Effect.gen(function* () {
      const fleet = yield* FleetService.FleetService;
      let operation = yield* fleet.startOperation(
        {
          request: {
            kind: "credential.propagate",
            instanceId: ProviderInstanceId.make("codex"),
            methodId: "key",
          },
          proof,
        },
        "session",
      );
      const kinds: Array<string> = [];
      for (let step = 0; step < 10 && operation.phase === "running"; step++) {
        const entry = waiting(operation);
        if (entry === undefined) break;
        const [environmentId, host] = entry;
        const interaction = host.interaction!;
        if (interaction.type !== "provider-auth") break;
        kinds.push(interaction.interaction.type);
        operation = yield* fleet.respondOperation(
          {
            operationId: operation.id,
            environmentId: EnvironmentId.make(environmentId),
            interactionId: interaction.id,
            response: { type: "provider-auth", response: { type: "code", value: "123456" } },
          },
          "session",
        );
      }
      assert.deepStrictEqual(kinds, ["browser", "code", "deviceCode", "credentials", "terminal"]);
      assert.strictEqual(operation.phase, "succeeded");

      const cancelled = yield* fleet.cancelOperation({ operationId: "fake-op-running" }, "session");
      assert.strictEqual(cancelled.phase, "cancelled");
      const key = yield* fleet.registerApprovalKey({ jwk: { kty: "EC", crv: "P-256" } }, "session");
      assert.strictEqual(key.keyId, "fake-key-1");
    }).pipe(Effect.provide(fakes)),
  );

  it.effect("without fakes, a host that joined no fleet lists no members", () =>
    Effect.gen(function* () {
      const host = yield* makeTestHost(new InProcessFleetNetwork(), { name: "solo" });
      const members = yield* onHost(
        host,
        Effect.flatMap(FleetService.FleetService, (fleet) => fleet.members).pipe(
          Effect.provide(FleetService.layerOverCore),
        ),
      );
      assert.deepStrictEqual(members.members, []);
      const installation = yield* Effect.flip(
        (yield* InstallationService.InstallationService).read,
      );
      assert.strictEqual(installation.reason, "unavailable");
    }).pipe(Effect.provide(InstallationService.layer), Effect.scoped),
  );
});
