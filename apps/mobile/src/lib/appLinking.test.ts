import * as NodeModule from "node:module";
import { describe, expect, it } from "vite-plus/test";

import type { NavigationState } from "@react-navigation/native";
import { parseLinkRouterConfig } from "@t3tools/shared/linkRouter";

import {
  FILE_PATH_LINK_PARAM,
  findLinkedRoute,
  findStackRoute,
  pairLinkPath,
  presentIncomingThreadUrl,
  restoreDraftLinkState,
  shouldHandleAppLink,
  updateLinkedRoute,
} from "./appLinking";

describe("shouldHandleAppLink", () => {
  it.each(["t3code://", "t3code:///", "t3code-dev://", "t3code-preview://", "robocode://"])(
    "ignores scheme-only URL %s",
    (url) => {
      expect(shouldHandleAppLink(url, true)).toBe(false);
    },
  );

  it.each([
    "t3code://threads/env-1/thread-1",
    "t3code-dev://threads/env-1/thread-1/files/packages/expo-development-client.ts",
    "t3code://pair?pairingUrl=x",
    "t3code-dev://settings/usage?tab=limits",
    "https://app.t3.codes/threads/env/thread?prompt=Fix%20expo-development-client%20and%20t3code://expo-sharing",
  ])("handles path-bearing URL %s", (url) => {
    expect(shouldHandleAppLink(url, true)).toBe(true);
  });

  it.each(["t3code://expo-development-client/?url=x", "t3code://expo-sharing/anything"])(
    "ignores lifecycle URL %s",
    (url) => {
      expect(shouldHandleAppLink(url, true)).toBe(false);
    },
  );
});

describe("presentIncomingThreadUrl", () => {
  const router = parseLinkRouterConfig({
    scheme: "robocode",
    routes: [
      { match: "t3-thread", target: "self" },
      { match: "codex", target: "codex" },
    ],
  });

  it("opens a thread this app's table claims", () => {
    expect(
      presentIncomingThreadUrl("robocode://t3-thread/v2/env-1/thread-1", router, "robocode"),
    ).toBe("robocode://threads/env-1/thread-1");
    expect(presentIncomingThreadUrl("t3-thread://v2/env-1/thread-1", router, "robocode")).toBe(
      "robocode://threads/env-1/thread-1",
    );
  });

  it("leaves an unconfigured, forwarded or non-thread link unchanged", () => {
    expect(presentIncomingThreadUrl("t3-thread://v2/env-1/thread-1", null, "robocode")).toBe(
      "t3-thread://v2/env-1/thread-1",
    );
    expect(presentIncomingThreadUrl("codex://c/abc", router, "robocode")).toBe("codex://c/abc");
    expect(presentIncomingThreadUrl("robocode://threads/env-1/thread-1", router, "robocode")).toBe(
      "robocode://threads/env-1/thread-1",
    );
    expect(presentIncomingThreadUrl("robocode://pair?pairingUrl=x", router, "robocode")).toBe(
      "robocode://pair?pairingUrl=x",
    );
  });
});

describe("file deep links", () => {
  const { getStateFromPath } = NodeModule.createRequire(
    NodeModule.createRequire(import.meta.url).resolve("@react-navigation/native/package.json"),
  )("@react-navigation/core") as {
    readonly getStateFromPath: typeof import("@react-navigation/native").getStateFromPath;
  };
  const screens = {
    ThreadFiles: "threads/:environmentId/:threadId/files",
    ThreadFile: `threads/:environmentId/:threadId/files/${FILE_PATH_LINK_PARAM}`,
    NotFound: "*",
  };

  it.each(["package.json", "packages/expo-development-client.ts", "a%20b/c.ts"])(
    "opens the file %s",
    (path) => {
      expect(getStateFromPath(`threads/env-1/thread-1/files/${path}`, { screens })?.routes).toEqual(
        [
          expect.objectContaining({
            name: "ThreadFile",
            params: {
              environmentId: "env-1",
              threadId: "thread-1",
              path: decodeURIComponent(path),
            },
          }),
        ],
      );
    },
  );
});

describe("cloud-only deep links", () => {
  it.each([
    "t3code://connect-onboarding",
    "t3code-dev://connect-onboarding/?source=x",
    "t3code://settings/waitlist",
    "t3code://settings/auth",
    "exp://192.168.1.2:8081/--/settings/auth",
  ])("ignores %s without cloud config", (url) => {
    expect(shouldHandleAppLink(url, false)).toBe(false);
    expect(shouldHandleAppLink(url, true)).toBe(true);
  });

  it.each([
    "t3code://settings",
    "t3code://settings/authors",
    "t3code://pair?next=settings/auth",
    "t3code://threads/env/thread/files/scripts/connect-onboarding",
    "t3code://new/draft/files/settings/auth",
    "exp://192.168.1.2:8081/--/threads/env/thread/files/settings/waitlist",
  ])("still handles %s without cloud config", (url) => {
    expect(shouldHandleAppLink(url, false)).toBe(true);
  });
});

describe("draft deep links", () => {
  it("opens the old draft URL on the thread screen with its draft identity", () => {
    const draft = { projectId: "project-1", environmentId: "env-1", draftId: "draft-1" };
    expect(
      restoreDraftLinkState(
        { routes: [{ name: "Home" }, { name: "Thread", params: draft }] },
        "/new/draft?draftId=draft-1",
      ),
    ).toEqual({
      index: 1,
      routes: [{ name: "Home" }, { name: "Thread", params: { draft } }],
    });
  });

  it.each([
    ["environment", "NewTaskEnvironment"],
    ["branch", "NewTaskBranch"],
    ["repositories", "NewTaskRepositories"],
    ["files", "NewTaskFiles"],
    ["files/src/index.ts", "NewTaskFile"],
    ["attachments/attachment-1", "NewTaskAttachment"],
    ["settings", "NewTaskThreadSettings"],
  ])("restores a draft beneath its %s screen", (path, name) => {
    const params = { environmentId: "env-1", projectId: "project-1" };
    const target = { name, params };
    expect(
      restoreDraftLinkState({ routes: [{ name: "Home" }, target] }, `/new/draft/${path}`),
    ).toEqual({
      index: 2,
      routes: [{ name: "Home" }, { name: "Thread", params: { draft: params } }, target],
    });
  });

  it.each(["/new/draft", "/new/draft/branch"])("drops the checkout a %s link names", (path) => {
    const project = { environmentId: "env-1", projectId: "project-1" };
    const linked = { ...project, branch: "other", worktreePath: "/elsewhere" };
    const name = path === "/new/draft" ? "Thread" : "NewTaskBranch";
    expect(restoreDraftLinkState({ routes: [{ name, params: linked }] }, path)?.routes[0]).toEqual({
      name: "Thread",
      params: { draft: project },
    });
  });

  it("leaves live-thread and project-selection links unchanged", () => {
    const state = { routes: [{ name: "Thread", params: { threadId: "thread-1" } }] };
    expect(restoreDraftLinkState(state, "/threads/env-1/thread-1")).toBe(state);
    expect(restoreDraftLinkState(state, "/new")).toBe(state);
    expect(restoreDraftLinkState(undefined, "/new/draft")).toBeUndefined();
  });
});

describe("nested link routes", () => {
  const settingsLink = {
    routes: [
      { name: "Home" },
      {
        name: "SettingsSheet",
        state: {
          routes: [
            { name: "Settings" },
            { name: "SettingsEnvironmentNew", params: { pairingUrl: "x", autoConnect: "1" } },
          ],
        },
      },
    ],
  };

  it("finds a route the link opens inside a nested navigator", () => {
    expect(findLinkedRoute(settingsLink, ["SettingsEnvironmentNew"])?.params).toEqual({
      pairingUrl: "x",
      autoConnect: "1",
    });
    expect(findLinkedRoute(settingsLink, ["ConnectionsNew"])).toBeUndefined();
  });

  it("rewrites a nested route without touching the rest of the state", () => {
    const next = updateLinkedRoute(settingsLink, ["SettingsEnvironmentNew"], (route) => ({
      ...route,
      params: { pairingUrl: "x" },
    }));
    expect(findLinkedRoute(next, ["SettingsEnvironmentNew"])?.params).toEqual({ pairingUrl: "x" });
    expect(next?.routes[0]).toBe(settingsLink.routes[0]);
    expect(updateLinkedRoute(settingsLink, ["ConnectionsNew"], (route) => route)).toBe(
      settingsLink,
    );
  });
});

describe("findStackRoute", () => {
  const stack = (key: string, routes: NavigationState["routes"]) =>
    ({
      key,
      index: routes.length - 1,
      routeNames: routes.map((route) => route.name),
      routes,
      stale: false,
      type: "stack",
    }) as NavigationState;

  it("finds a nested screen with the navigator that holds it", () => {
    const root = stack("root", [
      { key: "home", name: "Home" },
      {
        key: "settings",
        name: "Settings",
        state: stack("settings-stack", [{ key: "new-task", name: "NewTaskProject" }]),
      },
    ]);
    expect(findStackRoute(root, "NewTaskProject")).toEqual({
      navigatorKey: "settings-stack",
      routeKey: "new-task",
      focused: true,
    });
  });

  it("reports whether the screen is its navigator's focused route", () => {
    const covered = stack("root", [
      { key: "new-task", name: "NewTaskProject" },
      { key: "add-project", name: "AddProject" },
    ]);
    expect(findStackRoute(covered, "NewTaskProject")?.focused).toBe(false);
    expect(findStackRoute(covered, "AddProject")?.focused).toBe(true);
  });

  it("prefers the top-most screen and reports a missing one", () => {
    const root = stack("root", [
      { key: "first", name: "NewTaskProject" },
      { key: "second", name: "NewTaskProject" },
    ]);
    expect(findStackRoute(root, "NewTaskProject")?.routeKey).toBe("second");
    expect(findStackRoute(root, "Thread")).toBeUndefined();
  });
});

describe("pair links", () => {
  const pairingUrl = "https://apex.example.ts.net/pair#token=pairing-token";

  // connections/new is the pairing form's path in Stack.tsx; anything unmatched is Route not found.
  it.each(["pair", "/pair", "pair/"])("opens the pairing form for %s", (path) => {
    const link = `${path}?${new URLSearchParams({ pairingUrl })}`;
    const target = new URL(pairLinkPath(link), "robocode://app/");
    expect(target.pathname).toBe("/connections/new");
    expect(target.searchParams.get("pairingUrl")).toBe(pairingUrl);
  });

  it("drops everything but the pairing URL, so a link cannot ask to connect by itself", () => {
    expect(pairLinkPath(`pair?${new URLSearchParams({ pairingUrl, autoConnect: "1" })}`)).toBe(
      `connections/new?${new URLSearchParams({ pairingUrl })}`,
    );
    expect(pairLinkPath("pair")).toBe("connections/new");
  });

  it("marks each link, so one that arrives while the form is open refills it", () => {
    const link = `pair?${new URLSearchParams({ pairingUrl })}`;
    const first = new URL(pairLinkPath(link, "1"), "robocode://app/");
    const second = new URL(pairLinkPath(link, "2"), "robocode://app/");
    expect(first.searchParams.get("pairingUrl")).toBe(pairingUrl);
    expect([first.searchParams.get("linkId"), second.searchParams.get("linkId")]).toEqual([
      "1",
      "2",
    ]);
  });

  it.each(["pairing", "threads/pair", "settings?x=pair"])("leaves %s alone", (path) => {
    expect(pairLinkPath(path)).toBe(path);
  });
});
