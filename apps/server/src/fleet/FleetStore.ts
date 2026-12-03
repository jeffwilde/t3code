/**
 * FleetStore - the fleet service's durable documents under `<stateDir>/fleet`: members, approval
 * keys, operations, what this host applied and the owner's change policy. A document is one JSON
 * file, written atomically; names are hashed, so any id is safe as a name.
 *
 * @module FleetStore
 */
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";

export const FleetStoreCollection = Schema.Literals([
  "members",
  "approval-keys",
  "operations",
  "deliveries",
  "applied",
  "objects",
  "policy",
  "grants",
]);
export type FleetStoreCollection = typeof FleetStoreCollection.Type;

export class FleetStoreError extends Schema.TaggedError<FleetStoreError>()("FleetStoreError", {
  operation: Schema.Literals(["read", "decode", "write", "remove", "list"]),
  collection: FleetStoreCollection,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Failed to ${this.operation} a fleet ${this.collection} document.`;
  }
}

/** A document as stored: its own key beside its value, so a listing can recover the key. */
const storedJson = <A, I>(schema: Schema.Codec<A, I>) =>
  Schema.fromJsonString(
    Schema.Struct({ version: Schema.Literal(1), key: Schema.String, value: schema }),
  );

export class FleetStore extends Context.Service<
  FleetStore,
  {
    /** None when there is no document for `key`. */
    readonly read: <A, I>(
      collection: FleetStoreCollection,
      key: string,
      schema: Schema.Codec<A, I>,
    ) => Effect.Effect<Option.Option<A>, FleetStoreError>;
    readonly write: <A, I>(
      collection: FleetStoreCollection,
      key: string,
      schema: Schema.Codec<A, I>,
      value: A,
    ) => Effect.Effect<void, FleetStoreError>;
    readonly remove: (
      collection: FleetStoreCollection,
      key: string,
    ) => Effect.Effect<void, FleetStoreError>;
    /** Every document in a collection that decodes with `schema`, in a stable order. */
    readonly list: <A, I>(
      collection: FleetStoreCollection,
      schema: Schema.Codec<A, I>,
    ) => Effect.Effect<ReadonlyArray<A>, FleetStoreError>;
    /** Runs `use` with no other `exclusive` section in between, for read-modify-write. */
    readonly exclusive: <A, E, R>(use: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  }
>()("t3/fleet/FleetStore") {}

export const make = Effect.fn("FleetStore.make")(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const lock = yield* Semaphore.make(1);

  const fileFor = Effect.fn("FleetStore.fileFor")(function* (
    collection: FleetStoreCollection,
    key: string,
  ) {
    const hash = yield* digest.digest(Digest.sha256, new TextEncoder().encode(key));
    return path.join(directory, collection, `${Hex.encode(hash)}.json`);
  });

  const read = Effect.fn("FleetStore.read")(function* <A, I>(
    collection: FleetStoreCollection,
    key: string,
    schema: Schema.Codec<A, I>,
  ) {
    const file = yield* fileFor(collection, key);
    const text = yield* fs.readFileString(file).pipe(
      Effect.asSome,
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeedNone,
      ),
      Effect.mapError((cause) => new FleetStoreError({ operation: "read", collection, cause })),
    );
    if (Option.isNone(text)) return Option.none<A>();
    const document = yield* Schema.decodeEffect(storedJson(schema))(text.value).pipe(
      Effect.mapError((cause) => new FleetStoreError({ operation: "decode", collection, cause })),
    );
    return document.key === key ? Option.some(document.value) : Option.none<A>();
  });

  const write = Effect.fn("FleetStore.write")(function* <A, I>(
    collection: FleetStoreCollection,
    key: string,
    schema: Schema.Codec<A, I>,
    value: A,
  ) {
    const file = yield* fileFor(collection, key);
    const contents = yield* Schema.encodeEffect(storedJson(schema))({
      version: 1,
      key,
      value,
    }).pipe(
      Effect.mapError((cause) => new FleetStoreError({ operation: "write", collection, cause })),
    );
    yield* writeFileStringAtomically({ filePath: file, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError((cause) => new FleetStoreError({ operation: "write", collection, cause })),
    );
  });

  const remove = Effect.fn("FleetStore.remove")(function* (
    collection: FleetStoreCollection,
    key: string,
  ) {
    const file = yield* fileFor(collection, key);
    yield* fs
      .remove(file, { force: true })
      .pipe(
        Effect.mapError((cause) => new FleetStoreError({ operation: "remove", collection, cause })),
      );
  });

  const list = Effect.fn("FleetStore.list")(function* <A, I>(
    collection: FleetStoreCollection,
    schema: Schema.Codec<A, I>,
  ) {
    const folder = path.join(directory, collection);
    const names = yield* fs.readDirectory(folder).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed<ReadonlyArray<string>>([]),
      ),
      Effect.mapError((cause) => new FleetStoreError({ operation: "list", collection, cause })),
    );
    const decode = Schema.decodeOption(storedJson(schema));
    const documents = yield* Effect.forEach(
      names.filter((name) => /^[0-9a-f]{64}\.json$/.test(name)).toSorted(),
      (name) =>
        fs.readFileString(path.join(folder, name)).pipe(
          Effect.map((text) => decode(text).pipe(Option.map((document) => document.value))),
          Effect.orElseSucceed(() => Option.none<A>()),
        ),
    );
    return documents.flatMap((document) => (Option.isSome(document) ? [document.value] : []));
  });

  return FleetStore.of({ read, write, remove, list, exclusive: lock.withPermits(1) });
});

export const layer = Layer.effect(
  FleetStore,
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return yield* make(path.join(stateDir, "fleet"));
  }),
);
