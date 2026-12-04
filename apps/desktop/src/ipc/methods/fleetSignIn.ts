import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import {
  fleetSessionSignedIn,
  signInAndAttachFleet,
  signOutOfFleet as forgetFleetSignIn,
} from "../../app/fleetSignInFlow.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

const FleetSessionResult = Schema.Struct({ signedIn: Schema.Boolean });
const FleetSignInResult = Schema.Struct({ ok: Schema.Boolean });

export const getFleetSession = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_FLEET_SESSION_CHANNEL,
  payload: Schema.Void,
  result: FleetSessionResult,
  handler: Effect.fn("desktop.ipc.fleetSession.get")(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const signedIn = yield* Effect.tryPromise({
      try: () => fleetSessionSignedIn(environment.stateDir),
      catch: () => "fleet-session-unavailable" as const,
    }).pipe(Effect.orElseSucceed(() => false));
    return { signedIn };
  }),
});

export const startFleetSignIn = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.START_FLEET_SIGN_IN_CHANNEL,
  payload: Schema.Void,
  result: FleetSignInResult,
  handler: Effect.fn("desktop.ipc.fleetSignIn.start")(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const ok = yield* Effect.tryPromise({
      try: () =>
        signInAndAttachFleet({
          stateDir: environment.stateDir,
          homeDirectory: environment.homeDirectory,
          platform: environment.platform,
          userId: process.getuid?.(),
        }),
      catch: () => "fleet-sign-in-failed" as const,
    }).pipe(Effect.orElseSucceed(() => false));
    return { ok };
  }),
});

export const signOutOfFleet = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SIGN_OUT_FLEET_CHANNEL,
  payload: Schema.Void,
  result: FleetSignInResult,
  handler: Effect.fn("desktop.ipc.fleetSignIn.signOut")(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const ok = yield* Effect.tryPromise({
      try: () => forgetFleetSignIn(environment.stateDir).then(() => true),
      catch: () => "fleet-sign-out-failed" as const,
    }).pipe(Effect.orElseSucceed(() => false));
    return { ok };
  }),
});
