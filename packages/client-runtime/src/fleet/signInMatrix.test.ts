import {
  ProviderInstanceId,
  type ProviderAuthInteraction,
  type ProviderAuthMethod,
  type ProviderAuthState,
} from "@t3tools/contracts";
import { FAKE_FLEET_MEMBERS } from "@t3tools/shared/fleetFixtures";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import {
  defaultSignInMethod,
  providerSignInNavigation,
  signInCapabilities,
  signInStep,
  usableSignInMethods,
  useProviderSignIn,
  type FleetPlatformAdapter,
} from "./index.ts";
import { makeFakeFleetRpc } from "./testing/fakeFleetRpc.ts";
import {
  withScriptedSignIns,
  type ScriptedProvider,
  type ScriptedSignInHost,
} from "./testing/scriptedSignIn.ts";

// The UI device is never the host: every sign-in runs on beta and is driven from here.
const HOST = FAKE_FLEET_MEMBERS[1]!.environmentId;
const NOW = Date.parse("2026-12-03T12:00:00.000Z");

const CLAUDE = ProviderInstanceId.make("claude");
const CODEX = ProviderInstanceId.make("codex");
const MISTRAL = ProviderInstanceId.make("mistral");
const GROK = ProviderInstanceId.make("grok");

const method = (id: string, fields: Partial<ProviderAuthMethod> = {}): ProviderAuthMethod => ({
  id,
  name: id,
  description: null,
  type: "agent",
  remoteCapable: true,
  credentialScope: "per-host",
  ...fields,
});

const LOOPBACK_STATE = "state-0123456789abcdef";
const loopbackPage = (origin: string) =>
  `${origin}/oauth/authorize?client_id=app&redirect_uri=${encodeURIComponent(
    "http://127.0.0.1:1455/auth/callback",
  )}&state=${LOOPBACK_STATE}&response_type=code`;

const browser = (
  id: string,
  url: string,
  extra: Partial<Extract<ProviderAuthInteraction, { type: "browser" }>> = {},
): ProviderAuthInteraction => ({ type: "browser", id, url, requiresConsent: false, ...extra });
const deviceCode = (url: string): ProviderAuthInteraction => ({
  type: "deviceCode",
  id: "device",
  url,
  userCode: "WXYZ-1234",
});
const apiKey: ProviderAuthInteraction = {
  type: "credentials",
  id: "credentials",
  fields: [{ name: "apiKey", label: "API key", secret: true }],
};

const CLAUDE_PAGE = "https://claude.example/oauth/code";
const PROVIDERS: Record<string, ScriptedProvider> = {
  [CLAUDE]: {
    methods: [method("host-login", { preferred: true })],
    scripts: {
      "host-login": [
        browser("page", CLAUDE_PAGE),
        { type: "code", id: "code", url: CLAUDE_PAGE, label: "Paste the code" },
      ],
    },
  },
  [CODEX]: {
    methods: [
      method("device-code", { preferred: true, credentialScope: "fleet-brokered" }),
      method("managed-browser", { requires: ["loopbackCapture"] }),
      method("host-only", { remoteCapable: false }),
    ],
    scripts: {
      "device-code": [deviceCode("https://codex.example/device")],
      "managed-browser": [
        browser("loopback", loopbackPage("https://codex.example"), { acceptsCallback: true }),
      ],
    },
  },
  [MISTRAL]: {
    methods: [method("browser", { preferred: true }), method("api-key")],
    scripts: {
      browser: [browser("page", "https://mistral.example/sign-in", { requiresConsent: true })],
      "api-key": [apiKey],
    },
  },
  [GROK]: {
    methods: [
      method("browser", { preferred: true }),
      method("api-key", { credentialScope: "fleet-replicable" }),
      method("device-code"),
    ],
    scripts: {
      browser: [browser("page", "https://grok.example/sign-in")],
      "api-key": [apiKey],
      "device-code": [deviceCode("https://grok.example/device")],
    },
  },
};

interface Platform {
  readonly name: "web" | "desktop" | "android";
  readonly adapter: FleetPlatformAdapter;
  readonly opened: Array<string>;
  readonly captured: Array<string>;
}

const callbackFor = (authorizationUrl: string) => {
  const page = new URL(authorizationUrl);
  return `${page.searchParams.get("redirect_uri")}?code=granted&state=${page.searchParams.get("state")}`;
};

const makePlatform = (name: Platform["name"]): Platform => {
  const opened: Array<string> = [];
  const captured: Array<string> = [];
  const openUrl = (url: string) => Effect.sync(() => void opened.push(url));
  const captureLoopback =
    name === "web"
      ? undefined
      : name === "desktop"
        ? // Desktop IPC opens the system browser and resolves with the redirect.
          (url: string) => Effect.sync(() => (captured.push(url), callbackFor(url)))
        : // The phone's web view loads pages until a navigation answers the sign-in.
          (url: string) =>
            Effect.sync(() => {
              captured.push(url);
              const pages = ["https://codex.example/consent", callbackFor(url)];
              for (const page of pages) {
                const decision = providerSignInNavigation(url, page);
                if (decision.action === "complete") return decision.callbackUrl;
              }
              throw new Error("The web view never reached the callback.");
            });
  return {
    name,
    opened,
    captured,
    adapter: {
      openUrl,
      ...(captureLoopback === undefined ? {} : { captureLoopback }),
      CodeEntry: `${name}-code-field`,
    },
  };
};

const PLATFORMS = ["web", "desktop", "android"] as const;

/** Signs in the way every client's UI does: draw the step, answer it, until the host is done. */
const drive = Effect.fn("drive")(function* (
  host: ScriptedSignInHost,
  platform: Platform,
  instanceId: ProviderInstanceId,
  methodId: string | undefined,
) {
  const signIn = useProviderSignIn(host.rpc, platform.adapter, HOST, instanceId);
  const capabilities = signInCapabilities(platform.adapter);
  const steps: Array<string> = [];
  let state: ProviderAuthState = yield* signIn.start(methodId);
  for (let turn = 0; turn < 8; turn++) {
    const step = signInStep(state, capabilities, NOW);
    steps.push(step.step);
    if (step.step === "succeeded") break;
    switch (step.step) {
      case "browser":
        if (step.requiresConsent) {
          state = yield* signIn.respond(step.interactionId, { type: "browser", action: "accept" });
          if (state.interaction?.id === step.interactionId)
            state = yield* host.finishStep(instanceId);
        } else {
          state = yield* host.finishStep(instanceId);
        }
        break;
      case "code":
        state = yield* signIn.respond(step.interactionId, { type: "code", value: "ABC123" });
        break;
      case "device-code":
        state = yield* host.finishStep(instanceId);
        break;
      case "credentials":
        state = yield* signIn.respond(step.interactionId, {
          type: "credentials",
          values: { apiKey: "test-key" },
        });
        break;
      default:
        return yield* Effect.die(`Unexpected step ${step.step}`);
    }
  }
  return steps;
});

const setUp = Effect.gen(function* () {
  return yield* withScriptedSignIns(yield* makeFakeFleetRpc, PROVIDERS);
});

const methodsOf = (host: ScriptedSignInHost, instanceId: ProviderInstanceId) =>
  Effect.map(
    Stream.runHead(host.rpc.providerAuth.state(HOST, instanceId)),
    (state) => Option.getOrThrow(state).methods ?? [],
  );

describe("sign-in matrix (host is not the UI device)", () => {
  it.effect("Claude: the page opens once, then the code it shows goes back to the host", () =>
    Effect.gen(function* () {
      for (const name of PLATFORMS) {
        const host = yield* setUp;
        const platform = makePlatform(name);
        const choice = defaultSignInMethod(
          yield* methodsOf(host, CLAUDE),
          signInCapabilities(platform.adapter),
        );
        expect(choice.kind === "method" && choice.method.id).toBe("host-login");
        const steps = yield* drive(host, platform, CLAUDE, "host-login");
        expect([name, steps]).toEqual([name, ["browser", "code", "succeeded"]]);
        expect(platform.opened).toEqual([CLAUDE_PAGE]);
        expect(host.starts[0]?.interactionKinds).toContain("code");
      }
    }),
  );

  it.effect(
    "Codex: device code everywhere; the managed browser only where loopback is caught",
    () =>
      Effect.gen(function* () {
        for (const name of PLATFORMS) {
          const host = yield* setUp;
          const platform = makePlatform(name);
          const capabilities = signInCapabilities(platform.adapter);
          const methods = yield* methodsOf(host, CODEX);
          expect(usableSignInMethods(methods, capabilities).map((m) => m.id)).toEqual(
            name === "web" ? ["device-code"] : ["device-code", "managed-browser"],
          );

          expect(yield* drive(host, platform, CODEX, "device-code")).toEqual([
            "device-code",
            "succeeded",
          ]);
          expect(platform.opened).toEqual(["https://codex.example/device"]);
          if (name === "web") continue;

          const steps = yield* drive(host, platform, CODEX, "managed-browser");
          expect(steps).toEqual(["succeeded"]);
          expect(host.starts.at(-1)?.callbackMode).toBe("client");
          expect(platform.captured).toEqual([loopbackPage("https://codex.example")]);
          expect(host.completions).toEqual([
            `http://127.0.0.1:1455/auth/callback?code=granted&state=${LOOPBACK_STATE}`,
          ]);
          // The capture opened the page; the client did not open it a second time.
          expect(platform.opened).toEqual(["https://codex.example/device"]);
        }
      }),
  );

  it.effect("Mistral: the browser page after consent, and an API key", () =>
    Effect.gen(function* () {
      for (const name of PLATFORMS) {
        const host = yield* setUp;
        const platform = makePlatform(name);
        expect(yield* drive(host, platform, MISTRAL, undefined)).toEqual(["browser", "succeeded"]);
        expect(host.starts[0]?.methodId).toBeUndefined();
        expect(platform.opened).toEqual(["https://mistral.example/sign-in"]);
        expect(yield* drive(host, platform, MISTRAL, "api-key")).toEqual([
          "credentials",
          "succeeded",
        ]);
      }
    }),
  );

  it.effect("Grok: browser, API key and the x.ai device code", () =>
    Effect.gen(function* () {
      for (const name of PLATFORMS) {
        const host = yield* setUp;
        const platform = makePlatform(name);
        expect(yield* drive(host, platform, GROK, "browser")).toEqual(["browser", "succeeded"]);
        expect(yield* drive(host, platform, GROK, "api-key")).toEqual(["credentials", "succeeded"]);
        expect(yield* drive(host, platform, GROK, "device-code")).toEqual([
          "device-code",
          "succeeded",
        ]);
        expect(platform.opened).toEqual([
          "https://grok.example/sign-in",
          "https://grok.example/device",
        ]);
      }
    }),
  );
});
