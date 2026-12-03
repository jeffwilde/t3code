import { EnvironmentHttpApi, EnvironmentHttpForbiddenError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

const refuse = () =>
  Effect.fail(
    new EnvironmentHttpForbiddenError({ message: "This host does not accept fleet links yet." }),
  );

/**
 * Host-to-host fleet API. Every host refuses it, before reading any credential, until the fleet
 * core and its reviewed trust design replace this handler.
 */
export const layer = HttpApiBuilder.group(EnvironmentHttpApi, "fleet", (handlers) =>
  handlers
    .handle("hostRecordRead", refuse)
    .handle("operationDeliver", refuse)
    .handle("credentialOffer", refuse)
    .handle("credentialBroker", refuse),
);
