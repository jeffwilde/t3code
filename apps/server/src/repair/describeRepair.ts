import type {
  ProviderDriverKind,
  ProviderInstallEvidence,
  RepairAction,
  RepairDescriptor,
  ServerProvider,
  ServerProviderAuth,
  ServerProviderVersionAdvisory,
} from "@t3tools/contracts";
import {
  describeProviderInstallEvidence,
  type ProviderMaintenanceDescribers,
} from "@t3tools/provider-core/server/maintenanceResolver";

import { redactFacts } from "./redact.ts";

/**
 * Fleet builds never tell the user to act outside the app (S3). Where the product would print an
 * instruction, it publishes a repair descriptor instead: neutral, redacted facts that the client
 * shows with a "Fix" action, which prepares a repair packet for an agent.
 */

const describe = (input: {
  readonly kind: RepairDescriptor["kind"];
  readonly subject: RepairDescriptor["subject"];
  readonly facts: Readonly<Record<string, string | null | undefined>>;
  readonly actions: ReadonlyArray<RepairAction>;
}): RepairDescriptor => {
  const present: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.facts)) {
    if (value !== null && value !== undefined) present[key] = value;
  }
  return {
    kind: input.kind,
    subject: input.subject,
    facts: redactFacts(present),
    actions: [...input.actions],
  };
};

const evidenceFacts = (evidence: ProviderInstallEvidence | undefined) => ({
  manager: evidence?.manager,
  storePrefix: evidence?.storePrefix,
  executable: evidence?.executableRealPath,
  package: evidence?.packageName,
  readOnly: evidence?.readOnly === undefined ? undefined : String(evidence.readOnly),
});

/** A CLI behind its latest version that this host cannot update itself. */
export const describeProviderVersionRepair = (input: {
  readonly driver: ProviderDriverKind;
  readonly advisory: ServerProviderVersionAdvisory;
}): RepairDescriptor | undefined => {
  const { advisory } = input;
  if (advisory.status !== "behind_latest" || advisory.canUpdate) return undefined;
  return describe({
    kind: "provider.version",
    subject: { driver: input.driver },
    facts: {
      installed: advisory.currentVersion,
      latest: advisory.latestVersion,
      ...evidenceFacts(advisory.evidence),
    },
    actions: ["fix-with-agent", "retry"],
  });
};

/** The maintenance resolver's describers for fleet builds. */
export const fleetMaintenanceDescribers: typeof ProviderMaintenanceDescribers.Service = {
  describeEvidence: ({ capabilities }) => describeProviderInstallEvidence(capabilities),
  describeRepair: ({ driver, advisory }) => describeProviderVersionRepair({ driver, advisory }),
};

const describeAuthRepair = (provider: ServerProvider): RepairDescriptor | undefined => {
  if (provider.auth.status !== "unauthenticated") return undefined;
  return describe({
    kind: "provider.auth",
    subject: { instanceId: provider.instanceId, driver: provider.driver },
    facts: { auth: provider.auth.status, method: provider.auth.type },
    actions: ["sign-in", "fix-with-agent"],
  });
};

/** Problems with no slot of their own: a missing CLI, or a version the policy will not run. */
const describeProviderRepairs = (provider: ServerProvider): ReadonlyArray<RepairDescriptor> => {
  if (!provider.enabled) return [];
  const subject = { instanceId: provider.instanceId, driver: provider.driver };
  const repairs: RepairDescriptor[] = [];
  if (!provider.installed) {
    repairs.push(
      describe({
        kind: "provider.missing",
        subject,
        facts: { installed: "false" },
        actions: ["fix-with-agent", "retry"],
      }),
    );
  }
  const compatibility = provider.compatibilityAdvisory;
  if (compatibility?.status === "broken" || compatibility?.status === "unsupported") {
    repairs.push(
      describe({
        kind: "provider.compat",
        subject,
        facts: {
          installed: provider.installedVersion ?? provider.version,
          compatibility: compatibility.status,
          recommendedVersion: compatibility.recommendedVersion,
          recommendedRange: compatibility.recommendedRange,
        },
        actions: ["fix-with-agent", "retry"],
      }),
    );
  }
  return repairs;
};

const withInstance = (repair: RepairDescriptor, provider: ServerProvider): RepairDescriptor =>
  repair.subject.instanceId === provider.instanceId
    ? repair
    : { ...repair, subject: { ...repair.subject, instanceId: provider.instanceId } };

/**
 * Text that sends the user outside the app: a command, a path in their home, a terminal, system
 * settings, or an install/run/update step on the host.
 */
const OUT_OF_APP = new RegExp(
  [
    "`",
    "~/",
    String.raw`\b(?:Run|Install|Update|Check|Configure)\b`,
    "System Settings",
    "in a terminal",
    String.raw`on this (?:T3 server )?(?:host|machine)`,
  ].join("|"),
);

export const sendsUserOutOfApp = (text: string | undefined): boolean =>
  text !== undefined && OUT_OF_APP.test(text);

const neutralStatusText = (provider: ServerProvider): string => {
  const name = provider.displayName ?? "This provider";
  if (!provider.installed) return `${name} is not installed on this host.`;
  if (provider.auth.status === "unauthenticated") return `${name} is not signed in.`;
  return `${name} needs attention on this host.`;
};

const withoutOutOfAppText = (provider: ServerProvider): ServerProvider => {
  let next = provider;
  if (sendsUserOutOfApp(next.message)) next = { ...next, message: neutralStatusText(next) };
  if (sendsUserOutOfApp(next.unavailableReason)) {
    next = { ...next, unavailableReason: neutralStatusText(next) };
  }
  if (next.subProviders?.some((sub) => sendsUserOutOfApp(sub.unavailableReason))) {
    next = {
      ...next,
      subProviders: next.subProviders.map((sub) =>
        sendsUserOutOfApp(sub.unavailableReason)
          ? { ...sub, unavailableReason: `${sub.name} is not signed in.` }
          : sub,
      ),
    };
  }
  return next;
};

/**
 * Applied to every provider snapshot a fleet build publishes. Idempotent, so a republished
 * snapshot compares equal and does not loop.
 */
export const presentProviderForFleet = (provider: ServerProvider): ServerProvider => {
  let next = withoutOutOfAppText(provider);
  const advisory = provider.versionAdvisory;
  const versionRepair =
    advisory === undefined
      ? undefined
      : (advisory.repair ?? describeProviderVersionRepair({ driver: provider.driver, advisory }));
  if (advisory !== undefined && versionRepair !== undefined) {
    const versionAdvisory: ServerProviderVersionAdvisory = {
      ...advisory,
      repair: withInstance(versionRepair, provider),
      message: null,
      updateCommand: null,
    };
    next = { ...next, versionAdvisory };
  } else if (advisory && !advisory.canUpdate && advisory.updateCommand !== null) {
    // A command only the user could run on the host. Commands the app runs itself stay: clients
    // show their Update action only when one is present.
    next = { ...next, versionAdvisory: { ...advisory, updateCommand: null } };
  }
  const authRepair = describeAuthRepair(next);
  if (authRepair !== undefined && next.auth.repair === undefined) {
    const auth: ServerProviderAuth = { ...next.auth, repair: authRepair };
    next = { ...next, auth };
  } else if (authRepair === undefined && next.auth.repair !== undefined) {
    const { repair: _stale, ...auth } = next.auth;
    next = { ...next, auth };
  }
  const repairs = describeProviderRepairs(next);
  if (repairs.length > 0) {
    next = { ...next, repair: repairs };
  } else if (next.repair !== undefined) {
    const { repair: _stale, ...rest } = next;
    next = rest;
  }
  return next;
};
