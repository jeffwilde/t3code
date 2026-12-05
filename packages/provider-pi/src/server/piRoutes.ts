import {
  credentialsFromAuthJson,
  piRoutes,
  withHarnessRoutes,
} from "@t3tools/provider-core/server/harnessRoutes";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import type { ServerProvider } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { piHome } from "./usage.ts";

/**
 * The snapshot with the routes Pi's own credentials give (auth.json in Pi's agent directory, and
 * provider keys in its environment). Only the kind of each credential is read, never its value.
 */
export const withPiRoutes = Effect.fn("withPiRoutes")(function* (
  snapshot: ServerProvider,
  environment: NodeJS.ProcessEnv,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = piHome(environment, yield* HostProcess.HomeDirectory, yield* HostProcess.Platform);
  const agentDir = environment.PI_CODING_AGENT_DIR
    ? expandHomePath(environment.PI_CODING_AGENT_DIR, home)
    : path.join(home, ".pi", "agent");
  const contents = yield* fs
    .readFileString(path.join(agentDir, "auth.json"))
    .pipe(Effect.orElseSucceed(() => "{}"));
  return withHarnessRoutes(snapshot, piRoutes(credentialsFromAuthJson(contents), environment));
});
