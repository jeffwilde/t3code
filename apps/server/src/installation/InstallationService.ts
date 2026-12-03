import {
  FleetError,
  type ChangePolicy,
  type ConfigOwnership,
  type InstallationDeclaration,
  type InstallationEvidence,
  type RepairKind,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { FAKE_FLEET_HOST_RECORDS } from "@t3tools/shared/fleetFixtures";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { resolveServerInstallationEvidence } from "../cli/invocation.ts";
import { resolveServiceLauncherMode } from "../cloud/serviceLauncherClient.ts";
import * as ServerConfig from "../config.ts";
import {
  installationDeclarationPath,
  readInstallationDeclaration,
  type DeclarationReading,
} from "./installationDeclaration.ts";
import {
  emptySkillIndex,
  indexInstallationSkills,
  selectSkills,
  type SkillIndex,
  type SkillSelection,
} from "./skillRoles.ts";
import { serverPathTrustPolicy, type PathTrustPolicy } from "./trustedPath.ts";

/** A declared installation skill, as the server found it on disk. */
export interface InstallationSkill {
  readonly id: string;
  readonly path: string;
  readonly handles: ReadonlyArray<RepairKind>;
  /** Content hash, published in host records so drift between hosts shows. */
  readonly hash: string;
}

/**
 * What this host knows about how it was installed. The product records evidence; skills name the
 * route. A declaration counts only from a path the server user cannot write.
 */
export interface InstallationSnapshot {
  readonly evidence: InstallationEvidence;
  readonly route: { readonly id: string; readonly label: string } | undefined;
  readonly declarationTrusted: boolean;
  readonly configOwnership: ConfigOwnership;
  readonly configRepositoryPath: string | undefined;
  readonly changePolicy: ChangePolicy;
  readonly skills: ReadonlyArray<InstallationSkill>;
  /** The trusted `installation.json` as decoded, for adapters, declared versions and deploys. */
  readonly declaration?: InstallationDeclaration | undefined;
}

export class InstallationService extends Context.Service<
  InstallationService,
  {
    readonly read: Effect.Effect<InstallationSnapshot, FleetError>;
    /** The skills a repair of `kind` loads, or diagnose-only when nothing may act. */
    readonly selectSkills: (input: {
      readonly kind: RepairKind;
      readonly evidence?: { readonly readOnly?: boolean; readonly storePrefix?: string };
    }) => Effect.Effect<SkillSelection, FleetError>;
  }
>()("t3/installation/InstallationService") {}

/** Without a declaration the app proposes every change and asks before applying it. */
export const DEFAULT_CHANGE_POLICY: ChangePolicy = { push: "pull-request", deploy: "ask" };

const DECLARATION_TTL = Duration.minutes(1);

interface InstallationState {
  readonly reading: DeclarationReading;
  readonly index: SkillIndex;
}

/** A rejected declaration still claims the host for something external, so nothing acts. */
const ownershipOf = (reading: DeclarationReading): ConfigOwnership | undefined =>
  reading.status === "accepted"
    ? (reading.declaration.configOwnership ?? "app-owned")
    : reading.status === "absent"
      ? "app-owned"
      : undefined;

const snapshotOf = (
  evidence: InstallationEvidence,
  { reading, index }: InstallationState,
): InstallationSnapshot => {
  const declaration = reading.status === "accepted" ? reading.declaration : undefined;
  return {
    evidence,
    route: declaration?.route && { id: declaration.route.id, label: declaration.route.label },
    declarationTrusted: declaration !== undefined,
    configOwnership: ownershipOf(reading) ?? "declared",
    configRepositoryPath: declaration?.configRepository?.localPath,
    changePolicy: declaration?.changePolicy ?? DEFAULT_CHANGE_POLICY,
    skills: index.skills.flatMap((skill) => {
      const ref = declaration?.skills?.find((candidate) => candidate.id === skill.id);
      return ref
        ? [{ id: skill.id, path: ref.path, handles: skill.handles, hash: skill.hash }]
        : [];
    }),
    declaration,
  };
};

/**
 * `declarationPath` and `policy` are fixed in production; tests point them at a fixture.
 * The declaration and skills are re-read at most once a minute, so a deploy that only
 * changes them needs no restart.
 */
const make = Effect.fn("InstallationService.make")(function* (options?: {
  readonly declarationPath?: string;
  readonly policy?: PathTrustPolicy;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const launcher = yield* resolveServiceLauncherMode().pipe(
    Effect.orElseSucceed(() => ({ managed: false })),
  );
  const evidence = yield* resolveServerInstallationEvidence({
    managedBy: config.mode === "desktop" ? "desktop" : launcher.managed ? "t3-boot" : undefined,
  });
  const policy = options?.policy ?? (yield* serverPathTrustPolicy);
  const declarationPath =
    options?.declarationPath ?? installationDeclarationPath(yield* HostProcess.Platform);

  const readState = Effect.gen(function* () {
    const reading = yield* readInstallationDeclaration(declarationPath, policy);
    const index =
      reading.status === "accepted"
        ? yield* indexInstallationSkills(
            reading.declaration.skills ?? [],
            path.dirname(reading.path),
            policy,
          )
        : emptySkillIndex;
    if (reading.status === "rejected" || index.rejected.length > 0) {
      yield* Effect.logWarning("Ignoring untrusted installation files", {
        declaration: reading.status === "rejected" ? reading.reason : "accepted",
        skills: index.rejected.map((skill) => `${skill.id}: ${skill.reason}`),
      });
    }
    return { reading, index } satisfies InstallationState;
  }).pipe(Effect.provideService(FileSystem.FileSystem, fs), Effect.provideService(Path.Path, path));
  const cache = yield* Cache.make({
    capacity: 1,
    timeToLive: DECLARATION_TTL,
    lookup: () => readState,
  });
  const state = Cache.get(cache, undefined);

  return InstallationService.of({
    read: state.pipe(Effect.map((current) => snapshotOf(evidence, current))),
    selectSkills: Effect.fn("InstallationService.selectSkills")(function* (input) {
      const current = yield* state;
      return selectSkills({
        kind: input.kind,
        index: current.index,
        configOwnership: ownershipOf(current.reading),
        evidence: input.evidence,
      });
    }),
  });
});

export const layer = Layer.effect(InstallationService, make());

export const layerTest = (options: {
  readonly declarationPath: string;
  readonly policy: PathTrustPolicy;
}) => Layer.effect(InstallationService, make(options));

const diagnoseOnly = Effect.fn("InstallationService.selectSkills")(() =>
  Effect.succeed<SkillSelection>({ source: "diagnose-only" }),
);

/** A host that reports `snapshot` and lets nothing act on its behalf, for other streams' tests. */
export const layerSnapshot = (snapshot: InstallationSnapshot) =>
  Layer.succeed(
    InstallationService,
    InstallationService.of({ read: Effect.succeed(snapshot), selectSkills: diagnoseOnly }),
  );

/** The first scripted host's installation (`T3CODE_FLEET_FAKES=1`). */
export const layerFake = Layer.succeed(
  InstallationService,
  InstallationService.of({
    read: Effect.sync(() => {
      const record = FAKE_FLEET_HOST_RECORDS[0]!;
      return {
        evidence: record.installation.evidence,
        route: record.installation.route,
        declarationTrusted: record.installation.declarationTrusted,
        configOwnership: record.installation.configOwnership,
        configRepositoryPath: "/srv/example-installation",
        changePolicy: record.change.policy,
        skills: [
          {
            id: "example-provider-upgrade",
            path: "skills/provider-upgrade/SKILL.md",
            handles: ["provider.version"],
            hash: "sha256-0000",
          },
          {
            id: "example-hosts",
            path: "skills/hosts/SKILL.md",
            handles: ["host.add", "host.remove", "server.version"],
            hash: "sha256-1111",
          },
        ],
      };
    }),
    selectSkills: diagnoseOnly,
  }),
);
