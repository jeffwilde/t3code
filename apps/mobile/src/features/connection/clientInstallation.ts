import {
  ClientBootstrap,
  type ClientInstallationEvidence,
  type RepairDescriptor,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

/** What Android's package manager says about this install. None of it is secret. */
export interface AndroidInstallEvidence {
  readonly packageName: string;
  readonly versionName: string | null;
  readonly versionCode: number;
  readonly installingPackageName: string | null;
  readonly initiatingPackageName: string | null;
}

interface InstallSourceModule {
  evidence(): AndroidInstallEvidence | null;
  bootstrap(): string | null;
  openInstallerUpdate(): boolean;
}

// Android's own installers take a file, not an update request.
const PLATFORM_INSTALLERS = new Set([
  "com.android.packageinstaller",
  "com.google.android.packageinstaller",
  "com.android.shell",
]);

function nativeInstallSource(): InstallSourceModule | null {
  return Platform.OS === "android"
    ? requireOptionalNativeModule<InstallSourceModule>("T3InstallSource")
    : null;
}

export function readAndroidInstallEvidence(): AndroidInstallEvidence | null {
  try {
    return nativeInstallSource()?.evidence() ?? null;
  } catch {
    return null;
  }
}

/** The bootstrap file an installation ships inside the package, which the app cannot rewrite. */
export function readBundledClientBootstrap(): string | null {
  try {
    return nativeInstallSource()?.bootstrap() ?? null;
  } catch {
    return null;
  }
}

const decodeClientBootstrap = Schema.decodeUnknownOption(Schema.fromJsonString(ClientBootstrap));

/** The bundled bootstrap, or null when there is none or it does not decode. */
export function readClientBootstrap(): ClientBootstrap | null {
  const text = readBundledClientBootstrap();
  return text === null ? null : Option.getOrNull(decodeClientBootstrap(text));
}

/** This install as the fleet sees a client. An Android app never rewrites its own package. */
export function androidClientInstallation(
  evidence: AndroidInstallEvidence,
): ClientInstallationEvidence {
  return {
    platform: "android",
    ...(evidence.versionName ? { appVersion: evidence.versionName } : {}),
    ...(evidence.installingPackageName ? { installerPackage: evidence.installingPackageName } : {}),
    readOnly: true,
    selfUpdatable: false,
  };
}

/** The upgrade hand-off for a `client.version` repair: only an installer that takes updates. */
export function clientUpgradeAvailable(
  descriptor: RepairDescriptor,
  evidence: AndroidInstallEvidence | null,
): boolean {
  // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- install evidence, not an RPC client
  const subjectClient = descriptor.subject.client;
  return (
    descriptor.kind === "client.version" &&
    subjectClient?.platform === "android" &&
    descriptor.actions.includes("update-client") &&
    installerTakesUpdates(evidence)
  );
}

/** True when the app that installed this one can be asked for an update. */
export function installerTakesUpdates(evidence: AndroidInstallEvidence | null): boolean {
  const installer = evidence?.installingPackageName ?? null;
  return (
    installer !== null && installer !== evidence?.packageName && !PLATFORM_INSTALLERS.has(installer)
  );
}

/** Opens this app's page in the app that installed it. False when nothing could take it. */
export function openInstallerUpdate(): boolean {
  try {
    return nativeInstallSource()?.openInstallerUpdate() === true;
  } catch {
    return false;
  }
}
