import {
  CommandId,
  ComposerContextId,
  FleetError,
  ProjectId,
  type FleetRepairPrepareInput,
  type FleetRepairPrepareResult,
  type FleetRepairProjectRef,
  type RepairKind,
} from "@t3tools/contracts";
import { FAKE_FLEET_ALPHA } from "@t3tools/shared/fleetFixtures";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ServerConfig from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import * as InstallationService from "../installation/InstallationService.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { buildRepairPacket, packetDescriptor, type RepairSkill } from "./repairPacket.ts";

/**
 * Turns a repair descriptor into a repair thread's packet: the prompt, the installation skills
 * that handle its kind, and the output schema the agent submits against. The client launches the
 * thread with `orchestration.launchThread`.
 */
export class RepairService extends Context.Service<
  RepairService,
  {
    readonly prepare: (
      input: FleetRepairPrepareInput,
      sessionId: string,
    ) => Effect.Effect<FleetRepairPrepareResult, FleetError>;
  }
>()("t3/repair/RepairService") {}

export type RepairSkillSelection =
  | { readonly source: "installation" | "builtin"; readonly skills: ReadonlyArray<RepairSkill> }
  | { readonly source: "diagnose-only" };

/** Where packets live: `<baseDir>/repair/<packetId>/packet.json`, readable by the server only. */
export const repairPacketDir = (baseDir: string, path: Path.Path, packetId: string) =>
  path.join(baseDir, "repair", packetId);

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const failed = (detail: string) => new FleetError({ reason: "failed", detail });

export const make = Effect.fn("RepairService.make")(function* (options: {
  /** The installation's skills for a kind; the installation service owns which may act. */
  readonly selectSkills: (input: {
    readonly kind: RepairKind;
    readonly evidence?: { readonly readOnly?: boolean; readonly storePrefix?: string };
  }) => Effect.Effect<RepairSkillSelection, FleetError>;
}) {
  const config = yield* ServerConfig.ServerConfig;
  const installation = yield* InstallationService.InstallationService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;

  // Read from the caller's context: server.ts builds the fleet services before these two exist.
  const resolveProjectRef = Effect.fn("RepairService.resolveProjectRef")(function* (
    configRepositoryPath: string | undefined,
  ) {
    const environment = yield* Effect.serviceOption(ServerEnvironment);
    if (Option.isNone(environment)) {
      return yield* new FleetError({
        reason: "unavailable",
        detail: "This host cannot prepare repairs yet.",
      });
    }
    const environmentId = yield* environment.value.getEnvironmentId;
    if (configRepositoryPath === undefined) {
      return { kind: "scratch", environmentId } satisfies FleetRepairProjectRef;
    }
    const present = yield* fs.stat(configRepositoryPath).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.orElseSucceed(() => false),
    );
    if (!present) {
      return { kind: "scratch", environmentId } satisfies FleetRepairProjectRef;
    }
    const projectService = yield* Effect.serviceOption(ProjectService.ProjectService);
    if (Option.isSome(projectService)) {
      const existing = yield* projectService.value
        .getByWorkspaceRoot(configRepositoryPath)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isSome(existing) && existing.value.deletedAt === null) {
        return {
          kind: "config-repository",
          environmentId,
          projectId: existing.value.id,
        } satisfies FleetRepairProjectRef;
      }
      const title = path.basename(configRepositoryPath) || "nixfig";
      const created = yield* projectService.value
        .create({
          commandId: CommandId.make(yield* random.uuidV4()),
          projectId: ProjectId.make(yield* random.uuidV4()),
          title,
          workspaceRoot: configRepositoryPath,
          createWorkspaceRootIfMissing: false,
        })
        .pipe(
          Effect.mapError(
            () =>
              new FleetError({
                reason: "failed",
                detail: "This host could not register the nixfig checkout.",
              }),
          ),
        );
      return {
        kind: "config-repository",
        environmentId,
        projectId: created.id,
      } satisfies FleetRepairProjectRef;
    }
    const projects = yield* Effect.serviceOption(ProjectStoreV2);
    if (Option.isNone(projects)) {
      return { kind: "scratch", environmentId } satisfies FleetRepairProjectRef;
    }
    const project = yield* projects.value
      .findActiveByWorkspaceRoot(configRepositoryPath)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    return Option.match(project, {
      onNone: (): FleetRepairProjectRef => ({ kind: "scratch", environmentId }),
      onSome: (row): FleetRepairProjectRef => ({
        kind: "config-repository",
        environmentId,
        projectId: row.projectId,
      }),
    });
  });

  const prepare = Effect.fn("RepairService.prepare")(function* (
    input: FleetRepairPrepareInput,
    sessionId: string,
  ) {
    const snapshot = yield* installation.read;
    const evidence = {
      ...(input.descriptor.facts.readOnly === "true" ? { readOnly: true } : {}),
      ...(input.descriptor.facts.storePrefix
        ? { storePrefix: input.descriptor.facts.storePrefix }
        : {}),
    };
    const selection = yield* options.selectSkills({ kind: input.descriptor.kind, evidence });
    const projectRef = yield* resolveProjectRef(snapshot.configRepositoryPath);
    const packetId = (yield* random.uuidV4()).replaceAll("-", "");
    const skills = selection.source === "diagnose-only" ? [] : selection.skills;
    const result = buildRepairPacket({
      packetId,
      input,
      skills,
      diagnoseOnly: selection.source === "diagnose-only",
      projectRef,
    });
    const directory = repairPacketDir(config.baseDir, path, packetId);
    const record = {
      version: 1,
      packetId,
      createdAt: DateTime.formatIso(yield* DateTime.now),
      sessionId,
      scope: input.scope,
      descriptor: packetDescriptor(input.descriptor),
      skills: skills.map(({ id, hash }) => ({ id, hash })),
      skillSource: selection.source,
      changePolicy: snapshot.changePolicy,
      projectRef,
    };
    yield* encodeJson(record).pipe(
      Effect.tap(() => fs.makeDirectory(directory, { recursive: true, mode: 0o700 })),
      Effect.flatMap((json) =>
        fs.writeFileString(path.join(directory, "packet.json"), `${json}\n`, { mode: 0o600 }),
      ),
      Effect.mapError(() => failed("This host could not save the repair packet.")),
    );
    return result;
  });

  return RepairService.of({ prepare });
});

/**
 * Selects skills from the installation snapshot on hosts whose installation service has no
 * selector yet: declared skills that handle the kind, read from their absolute path.
 */
const selectFromSnapshot = Effect.fn("RepairService.selectFromSnapshot")(function* (input: {
  readonly kind: RepairKind;
}) {
  const installation = yield* InstallationService.InstallationService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const snapshot = yield* installation.read;
  if (!snapshot.declarationTrusted) return { source: "diagnose-only" } as const;
  const skills: RepairSkill[] = [];
  for (const skill of snapshot.skills) {
    if (!skill.handles.includes(input.kind) || !path.isAbsolute(skill.path)) continue;
    const body = yield* fs.readFileString(skill.path).pipe(Effect.option);
    if (Option.isSome(body)) {
      skills.push({ id: skill.id, name: skill.id, hash: skill.hash, body: body.value });
    }
  }
  return skills.length === 0
    ? ({ source: "diagnose-only" } as const)
    : ({ source: "installation", skills } as const);
});

export const layerWithoutInstallation = Layer.effect(
  RepairService,
  Effect.gen(function* () {
    const context = yield* Effect.context<
      InstallationService.InstallationService | FileSystem.FileSystem | Path.Path
    >();
    return yield* make({
      selectSkills: (input) => selectFromSnapshot(input).pipe(Effect.provideContext(context)),
    });
  }),
);

// The installation layer is memoized by reference, so this is the instance its siblings use.
export const layer = layerWithoutInstallation.pipe(Layer.provide(InstallationService.layer));

/** A fixed packet for the scripted fleet (`T3CODE_FLEET_FAKES=1`). */
export const layerFake = Layer.succeed(
  RepairService,
  RepairService.of({
    prepare: Effect.fn("RepairService.fake.prepare")((input: FleetRepairPrepareInput) =>
      Effect.succeed({
        prompt: `Read the attached repair packet and fix the ${input.descriptor.kind} problem it describes.`,
        context: {
          version: 1,
          records: [
            {
              version: 1,
              kind: "skill",
              contextId: ComposerContextId.make("fake-repair-skill"),
              label: "example-provider-upgrade",
              name: "example-provider-upgrade",
            },
          ],
        },
        suggestedModelSelection: null,
        projectRef: { kind: "scratch", environmentId: FAKE_FLEET_ALPHA },
        outputSchema: {
          type: "object",
          properties: { outcome: { type: "string", enum: ["fixed", "proposed", "diagnosed"] } },
          required: ["outcome"],
        },
      } satisfies FleetRepairPrepareResult),
    ),
  }),
);
