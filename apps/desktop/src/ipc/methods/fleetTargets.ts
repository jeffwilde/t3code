import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { currentFleetTargetDocument } from "../../app/fleetTargetDocument.ts";
import * as IpcChannels from "../channels.ts";
import { makeSyncIpcMethod } from "../DesktopIpc.ts";

export const getFleetTargets = makeSyncIpcMethod({
  channel: IpcChannels.GET_FLEET_TARGETS_CHANNEL,
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.fleetTargets.get")(function* () {
    return currentFleetTargetDocument();
  }),
});
