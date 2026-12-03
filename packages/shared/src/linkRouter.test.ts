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
    expect(
      parseLinkRouterConfig('{"scheme":"robocode","routes":[{"match":"https","target":"self"}]}'),
    ).toBeNull();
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

describe("fleet route table", () => {
  // The module has no built-in table. A fleet build supplies this document as T3CODE_LINK_ROUTER_JSON.
  const selfSchemes = [
    "t3-thread",
    "t3code",
    "t3code-dev",
    "t3code-preview",
    "t3code-fleet",
    "codex",
  ];
  const fleet = parseLinkRouterConfig(
    JSON.stringify({
      scheme: "robocode",
      routes: selfSchemes.map((match) => ({ match, target: "self" })),
    }),
  );

  it("parses to the router scheme and its self routes", () => {
    expect(fleet).toEqual({
      scheme: "robocode",
      routes: selfSchemes.map((match) => ({ match, target: "self" })),
    });
  });

  it.each(selfSchemes)("shows %s under the router scheme and opens it here", (subScheme) => {
    const stored = `${subScheme}://v2/env/thread?x=1#top`;
    const shown = `robocode://${subScheme}/v2/env/thread?x=1#top`;
    expect(displayAppLink(stored, fleet)).toBe(shown);
    expect(displayAppLink(shown, fleet)).toBe(shown);
    for (const url of [stored, shown]) {
      expect(dispatchAppLink(url, fleet)).toEqual({ action: "open-here", subScheme, url: stored });
    }
  });

  it("shows the native form when the target is the sub-scheme", () => {
    const handoff = parseLinkRouterConfig({
      scheme: "robocode",
      routes: [{ match: "codex", target: "codex" }],
    });
    expect(displayAppLink("codex://c/abc", handoff)).toBe("codex://c/abc");
    expect(displayAppLink("robocode://codex/c/abc", handoff)).toBe("codex://c/abc");
    expect(dispatchAppLink("codex://c/abc", handoff)).toEqual({
      action: "forward",
      url: "codex://c/abc",
    });
  });

  it.each([
    "http://example.com/a?b=1",
    "https://app.t3.codes/threads/env/thread",
    "mailto:a@example.com",
    "file:///tmp/a.txt",
  ])("leaves %s unwrapped", (url) => {
    expect(displayAppLink(url, fleet)).toBe(url);
    expect(dispatchAppLink(url, fleet)).toBeNull();
  });

  it.each([
    "t3-context://thread/abc",
    "t3-citation://source/1",
    "robocode://t3-context/thread/abc",
    "robocode://pair?pairingUrl=x",
    "vscode://file/tmp/a.txt",
  ])("leaves %s, which the table does not route, unchanged", (url) => {
    expect(displayAppLink(url, fleet)).toBe(url);
    expect(dispatchAppLink(url, fleet)).toBeNull();
  });

  it("leaves every link unchanged without a config", () => {
    for (const subScheme of selfSchemes) {
      const url = `${subScheme}://v2/env/thread`;
      expect(displayAppLink(url, null)).toBe(url);
      expect(dispatchAppLink(url, null)).toBeNull();
    }
    expect(displayAppLink("robocode://t3-thread/v2/env/thread", null)).toBe(
      "robocode://t3-thread/v2/env/thread",
    );
  });
});
