import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { InstallationDeclaration } from "@t3tools/contracts";

import { checkTrustedPath, type PathDistrustReason, type PathTrustPolicy } from "./trustedPath.ts";

const MAX_DECLARATION_BYTES = 1024 * 1024;

/**
 * Fixed per platform beside the managed policy. Never from an environment variable or a
 * setting: the server user controls those and could point at any store path, which any
 * user can create.
 */
export function installationDeclarationPath(platform: NodeJS.Platform): string {
  switch (platform) {
    case "darwin":
      return "/Library/Application Support/T3Code/installation.json";
    case "win32":
      return "C:\\Program Files\\T3Code\\installation.json";
    default:
      return "/etc/t3code/installation.json";
  }
}

const decodeDeclaration = Schema.decodeUnknownExit(Schema.fromJsonString(InstallationDeclaration));

export type DeclarationRejection = PathDistrustReason | "too-large" | "unreadable" | "invalid";

export type DeclarationReading =
  | { readonly status: "absent" }
  | {
      readonly status: "rejected";
      readonly path: string;
      readonly reason: DeclarationRejection;
      readonly at?: string;
    }
  | {
      readonly status: "accepted";
      readonly path: string;
      readonly realPath: string;
      readonly declaration: InstallationDeclaration;
    };

export const readInstallationDeclaration = Effect.fn("installation.readInstallationDeclaration")(
  function* (declarationPath: string, policy: PathTrustPolicy) {
    const fs = yield* FileSystem.FileSystem;
    // lstat, so a dangling link still counts as a declaration someone meant to install.
    const present = yield* fs.lstat(declarationPath).pipe(Effect.option);
    if (Option.isNone(present)) return { status: "absent" } satisfies DeclarationReading;
    const rejected = (reason: DeclarationRejection, at?: string): DeclarationReading => ({
      status: "rejected",
      path: declarationPath,
      reason,
      ...(at === undefined ? {} : { at }),
    });
    const trust = yield* checkTrustedPath(declarationPath, "File", policy);
    if (!trust.trusted) return rejected(trust.reason, trust.at);
    const info = yield* fs.stat(trust.realPath).pipe(Effect.option);
    if (Option.isNone(info)) return rejected("unreadable");
    if (Number(info.value.size) > MAX_DECLARATION_BYTES) return rejected("too-large");
    const text = yield* fs.readFileString(trust.realPath).pipe(Effect.option);
    if (Option.isNone(text)) return rejected("unreadable");
    const decoded = decodeDeclaration(text.value);
    if (Exit.isFailure(decoded)) return rejected("invalid");
    return {
      status: "accepted",
      path: declarationPath,
      realPath: trust.realPath,
      declaration: decoded.value,
    } satisfies DeclarationReading;
  },
);
