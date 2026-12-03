import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import { makeIsRepositoryStarred, makePushCredentialFor, makeStarRepository } from "./driver.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import * as GitHubRest from "./GitHubRest.ts";

describe("starred", () => {
  it.effect("checks and stars only a valid repository, true only on 204", () => {
    const paths: Array<string> = [];
    const starred = new Set(["user/starred/pingdotgg/t3code"]);
    const api = Layer.mock(GitHubRest.GitHubRest)({
      rest: (input) => {
        paths.push(`${input.method ?? "GET"} ${input.path}`);
        return starred.has(input.path)
          ? Effect.succeed({
              status: 204,
              headers: {},
              body: "",
              truncated: false,
              invalidUtf8: false,
            })
          : Effect.fail(
              new GitHubRequestPolicy.GitHubApiNotFoundError({
                host: input.host,
                operation: input.operation,
              }),
            );
      },
    });
    return Effect.gen(function* () {
      const isStarred = yield* makeIsRepositoryStarred;
      const star = yield* makeStarRepository;
      assert.isTrue(yield* isStarred("github.com", "pingdotgg/t3code"));
      assert.isFalse(yield* isStarred("github.com", "pingdotgg/uploadthing"));
      assert.isFalse(yield* isStarred("github.com", "pingdotgg/t3code/../../user"));
      assert.isFalse(yield* isStarred("github.com", "../repos"));
      assert.isTrue(yield* star("github.com", "pingdotgg/t3code"));
      assert.isFalse(yield* star("github.com", "pingdotgg/uploadthing"));
      assert.isFalse(yield* star("github.com", "pingdotgg/t3code/../../user"));
      assert.isFalse(yield* star("github.com", "../repos"));
      assert.deepStrictEqual(paths, [
        "GET user/starred/pingdotgg/t3code",
        "GET user/starred/pingdotgg/uploadthing",
        "PUT user/starred/pingdotgg/t3code",
        "PUT user/starred/pingdotgg/uploadthing",
      ]);
    }).pipe(Effect.provide(api));
  });
});

describe("pushCredentialFor", () => {
  it.effect("returns the host's credential redacted, and none for bad input or no sign-in", () => {
    const hosts: Array<string> = [];
    const credentials = Layer.mock(GitHubCredentials.GitHubCredentials)({
      get: (host) => {
        hosts.push(host);
        return host === "github.com"
          ? Effect.succeed({
              host,
              token: Redacted.make("ghp_fake"),
              source: "app" as const,
              fingerprint: "fp",
            })
          : Effect.fail(new GitHubCredentials.GitHubNotSignedInError({ host }));
      },
    });
    return Effect.gen(function* () {
      const pushCredentialFor = yield* makePushCredentialFor;
      const found = yield* pushCredentialFor({ host: "github.com", repository: "owner/config" });
      assert.isTrue(Option.isSome(found));
      const credential = Option.getOrThrow(found);
      assert.strictEqual(credential.source, "app");
      assert.strictEqual(Redacted.value(credential.token), "ghp_fake");
      assert.notInclude(String(credential.token), "ghp_fake");
      assert.isTrue(
        Option.isNone(yield* pushCredentialFor({ host: "ghe.example.com", repository: "o/r" })),
      );
      assert.isTrue(
        Option.isNone(yield* pushCredentialFor({ host: "evil.com/x", repository: "o/r" })),
      );
      assert.isTrue(
        Option.isNone(yield* pushCredentialFor({ host: "github.com", repository: "../repos" })),
      );
      assert.deepStrictEqual(hosts, ["github.com", "ghe.example.com"]);
    }).pipe(Effect.provide(credentials));
  });
});
