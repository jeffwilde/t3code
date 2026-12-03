import {
  ProviderInstanceId,
  type ResolvedProviderInstanceEnvironment,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

/**
 * Drivers resolve a route where their session process spawns, passing `ModelSelection.routeId ??
 * defaultRouteId`, and apply `envOverlay` over the instance environment, then remove `strip`.
 * Subscription sessions never receive an ambient API key, so a route's strip is never skipped.
 * Changing a live thread's route restarts its session.
 */

export interface BurnRouteRequest {
  readonly instanceId: ProviderInstanceId;
  readonly routeId: string | undefined;
  readonly threadId?: ThreadId | undefined;
  /** The instance environment the driver spawns with, where route keys are stored. */
  readonly environment: ResolvedProviderInstanceEnvironment;
}

export interface BurnRouteOverlay {
  readonly envOverlay: Readonly<Record<string, string>>;
  readonly strip: ReadonlyArray<string>;
}

export class BurnRouteUnavailableError extends Schema.TaggedError<BurnRouteUnavailableError>()(
  "BurnRouteUnavailableError",
  {
    instanceId: ProviderInstanceId,
    routeId: Schema.String,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export class BurnRouteResolver extends Context.Service<
  BurnRouteResolver,
  {
    readonly resolveRoute: (
      request: BurnRouteRequest,
    ) => Effect.Effect<BurnRouteOverlay, BurnRouteUnavailableError>;
  }
>()("@t3tools/provider-core/server/burnRoutes/BurnRouteResolver") {}

const emptyOverlay: BurnRouteOverlay = { envOverlay: {}, strip: [] };

export const layerPassThrough = Layer.succeed(BurnRouteResolver, {
  resolveRoute: Effect.fn("BurnRouteResolver.resolveRoute")(function () {
    return Effect.succeed(emptyOverlay);
  }),
});
