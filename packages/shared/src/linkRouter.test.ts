import { describe, expect, it } from "vite-plus/test";

import {
  dispatchAppLink,
  displayAppLink,
  parseLinkRouterConfig,
  type LinkRouterConfig,
} from "./linkRouter.ts";

const router: LinkRouterConfig = {
  scheme: "robocode",
  routes: [
    { match: "t3-thread", target: "self" },
    { match: "t3code", target: "self" },
    { match: "codex", target: "self" },
  ],
};

describe("parseLinkRouterConfig", () => {
  it("reads a scheme and first-match routes", () => {
    expect(
      parseLinkRouterConfig(
        '{"scheme":"robocode","routes":[{"match":"t3-thread","target":"self"},{"match":"t3-thread","target":"codex"},{"match":"codex","target":"codex"}]}',
      ),
    ).toEqual({
      scheme: "robocode",
      routes: [
        { match: "t3-thread", target: "self" },
        { match: "codex", target: "codex" },
      ],
    });
  });

  it("rejects a table that is not a router", () => {
    expect(parseLinkRouterConfig('{"scheme":"RoboCode","routes":[]}')).toBeNull();
    expect(parseLinkRouterConfig('{"scheme":"robocode","routes":[{"match":"https","target":"self"}]}')).toBeNull();
    expect(parseLinkRouterConfig("not json")).toBeNull();
  });
});

describe("displayAppLink", () => {
  it("shows an old thread link under this app without changing an unmatched link", () => {
    expect(displayAppLink("t3-thread://v2/env/thread:a/b", router)).toBe(
      "robocode://t3-thread/v2/env/thread:a/b",
    );
    expect(displayAppLink("t3-thread://v2/env/thread:a/b", null)).toBe(
      "t3-thread://v2/env/thread:a/b",
    );
    expect(displayAppLink("mailto:a@example.com", router)).toBe("mailto:a@example.com");
    expect(displayAppLink("https://app.t3.codes/threads/env/thread", router)).toBe(
      "https://app.t3.codes/threads/env/thread",
    );
  });

  it("keeps a shared Codex conversation for this app or for Codex", () => {
    expect(displayAppLink("codex://c/abc", router)).toBe("robocode://codex/c/abc");
    const handoff: LinkRouterConfig = {
      scheme: "robocode",
      routes: [{ match: "codex", target: "codex" }],
    };
    expect(displayAppLink("codex://c/abc", handoff)).toBe("codex://c/abc");
  });

  it("is stable when the link is already routed", () => {
    const routed = "robocode://t3-thread/v2/env/thread";
    expect(displayAppLink(routed, router)).toBe(routed);
  });
});

describe("dispatchAppLink", () => {
  it("opens a stored or routed thread here", () => {
    expect(dispatchAppLink("t3-thread://v2/env/thread", router)).toEqual({
      action: "open-here",
      subScheme: "t3-thread",
      url: "t3-thread://v2/env/thread",
    });
    expect(dispatchAppLink("robocode://t3-thread/v2/env/thread", router)).toEqual({
      action: "open-here",
      subScheme: "t3-thread",
      url: "t3-thread://v2/env/thread",
    });
  });

  it("forwards a sub-scheme whose route names the other app", () => {
    const handoff: LinkRouterConfig = {
      scheme: "robocode",
      routes: [{ match: "codex", target: "codex" }],
    };
    expect(dispatchAppLink("robocode://codex/c/abc", handoff)).toEqual({
      action: "forward",
      url: "codex://c/abc",
    });
  });
});
