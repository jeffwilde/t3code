/**
 * FleetHostKeys - this host's two P-256 key pairs (trust design 4.1): `signing` proves its fleet
 * requests, `sealing` receives secrets. Made once, kept in the server's secret store; the private
 * halves never leave the host, its logs or its records.
 *
 * @module FleetHostKeys
 */
import { FleetError } from "@t3tools/contracts";
import { computeDpopJwkThumbprint, type DpopPublicJwk } from "@t3tools/shared/dpop";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { generateHostKeyPair, publicJwkFromPrivateKey, type HostKeyPair } from "./fleetCrypto.ts";

const SECRET_NAME = "fleet-host-keys";

const StoredKeys = Schema.fromJsonString(
  Schema.Struct({ signing: Schema.String, sealing: Schema.String }),
);
const decodeStoredKeys = Schema.decodeOption(StoredKeys);
const encodeStoredKeys = Schema.encodeSync(StoredKeys);

export interface HostKeys {
  readonly signing: HostKeyPair;
  readonly sealing: HostKeyPair;
}

/** What other members pin: the public halves and the signing key's thumbprint. */
export interface HostKeyIdentity {
  readonly signing: DpopPublicJwk;
  readonly sealing: DpopPublicJwk;
  readonly fingerprint: string;
}

export function hostKeyIdentity(keys: HostKeys): HostKeyIdentity {
  return {
    signing: keys.signing.publicJwk,
    sealing: keys.sealing.publicJwk,
    fingerprint: computeDpopJwkThumbprint(keys.signing.publicJwk),
  };
}

export class FleetHostKeys extends Context.Service<
  FleetHostKeys,
  { readonly keys: HostKeys; readonly identity: HostKeyIdentity }
>()("t3/fleet/FleetHostKeys") {}

const fromPem = (signing: string, sealing: string): HostKeys => ({
  signing: { privateKeyPem: signing, publicJwk: publicJwkFromPrivateKey(signing) },
  sealing: { privateKeyPem: sealing, publicJwk: publicJwkFromPrivateKey(sealing) },
});

const unavailable = new FleetError({
  reason: "unavailable",
  detail: "This host's fleet keys could not be read.",
});

const loadOrCreate = Effect.fn("FleetHostKeys.loadOrCreate")(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const read = Effect.fn("FleetHostKeys.read")(function* () {
    const bytes = yield* secrets.get(SECRET_NAME);
    return Option.flatMap(bytes, (value) => decodeStoredKeys(new TextDecoder().decode(value)));
  });
  const stored = yield* read();
  if (Option.isSome(stored)) return fromPem(stored.value.signing, stored.value.sealing);
  const generated = { signing: generateHostKeyPair(), sealing: generateHostKeyPair() };
  const text = encodeStoredKeys({
    signing: generated.signing.privateKeyPem,
    sealing: generated.sealing.privateKeyPem,
  });
  // A concurrent start may have created them first; whichever landed is this host's.
  yield* secrets.create(SECRET_NAME, new TextEncoder().encode(text)).pipe(Effect.ignore);
  const landed = yield* read();
  return Option.isSome(landed) ? fromPem(landed.value.signing, landed.value.sealing) : generated;
});

export const make = loadOrCreate().pipe(
  Effect.mapError(() => unavailable),
  Effect.map((keys) => FleetHostKeys.of({ keys, identity: hostKeyIdentity(keys) })),
);

export const layer = Layer.effect(FleetHostKeys, make);

/** Fresh keys for tests and for hosts whose keys are not persisted. */
export const layerEphemeral = Layer.sync(FleetHostKeys, () => {
  const keys = { signing: generateHostKeyPair(), sealing: generateHostKeyPair() };
  return FleetHostKeys.of({ keys, identity: hostKeyIdentity(keys) });
});
