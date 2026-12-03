import {
  FleetError,
  type ChangePolicy,
  type ConfigOwnership,
  type InstallationEvidence,
  type RepairKind,
} from "@t3tools/contracts";
import { FAKE_FLEET_HOST_RECORDS } from "@t3tools/shared/fleetFixtures";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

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
}

export class InstallationService extends Context.Service<
  InstallationService,
  { readonly read: Effect.Effect<InstallationSnapshot, FleetError> }
>()("t3/installation/InstallationService") {}

/** Until the installation service lands, a host reports that it cannot describe itself yet. */
export const layer = Layer.succeed(
  InstallationService,
  InstallationService.of({
    read: Effect.fail(
      new FleetError({
        reason: "unavailable",
        detail: "This host cannot describe its installation yet.",
      }),
    ),
  }),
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
  }),
);
