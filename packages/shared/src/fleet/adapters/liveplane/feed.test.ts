import { expect, it } from "vite-plus/test";

import {
  fleetLiveplaneRefFromValue,
  parseFleetLiveplaneRef,
  prepareFleetFeedSubscription,
  readFleetFeedTargets,
  resolveFleetTargets,
} from "./feed.ts";

const ref = {
  governingAuthorityId: "authority",
  liveplaneId: "fleet-directory",
  stateSetId: "fleet",
  audience: "https://directory.example",
  exactKeys: ["t3.fleet.v1"],
};

it("builds a FeedService subscribe request with the bearer only in the header", () => {
  const bearer = "capability-token-value";
  const subscription = prepareFleetFeedSubscription({ ref, bearer, nowUnixMs: 1_800_000_000_000 });
  expect(subscription).toMatchObject({
    service: "liveplane.feed.v1.FeedService",
    method: "Subscribe",
    route: "/v1/feed",
    subscribeHeader: "liveplane-subscribe-request",
    body: {
      stateSet: {
        liveplane: { governingAuthorityId: "authority", liveplaneId: "fleet-directory" },
        stateSetId: "fleet",
      },
      selector: { exactKeys: ["t3.fleet.v1"] },
    },
    accessRequest: { operation: "state.feed", stateSetId: "fleet", nowUnixMs: 1_800_000_000_000 },
  });
  expect(subscription?.authorization).toBe(`Bearer ${bearer}`);
  expect(JSON.stringify(subscription?.body)).not.toContain(bearer);
  expect(JSON.stringify(subscription?.accessRequest)).not.toContain(bearer);
  expect(Object.keys(subscription?.body ?? {})).toEqual(["stateSet", "selector"]);
});

it("accepts only a non-secret directory reference", () => {
  expect(parseFleetLiveplaneRef("")).toBeNull();
  expect(parseFleetLiveplaneRef(JSON.stringify(ref))).toEqual(ref);
  expect(fleetLiveplaneRefFromValue(ref)).toEqual(ref);
  expect(
    parseFleetLiveplaneRef(JSON.stringify({ ...ref, bearer: "capability-token-value" })),
  ).toBeNull();
  expect(
    parseFleetLiveplaneRef(
      JSON.stringify({ ...ref, audience: "https://user:secret@directory.example" }),
    ),
  ).toBeNull();
});

it("uses a feed target list and keeps the pin when the feed is absent", async () => {
  const pinned = JSON.stringify([{ environmentId: "pinned", origin: "https://pinned.example" }]);
  const fed = JSON.stringify([{ environmentId: "fed", origin: "https://fed.example" }]);
  const bearer = "capability-token-value";
  const fromFeed = await resolveFleetTargets({
    pinnedJson: pinned,
    ref,
    bearer,
    nowUnixMs: 10,
    readKey: async (subscription) => {
      expect(subscription.authorization).toBe(`Bearer ${bearer}`);
      expect(JSON.stringify(subscription.body)).not.toContain(bearer);
      return fed;
    },
  });
  expect(fromFeed).toEqual({
    source: "feed",
    targets: [{ environmentId: "fed", origin: "https://fed.example" }],
  });
  const absent = await resolveFleetTargets({
    pinnedJson: pinned,
    ref,
    bearer,
    nowUnixMs: 10,
    readKey: async () => null,
  });
  expect(absent.source).toBe("pin");
  expect(absent.targets).toEqual([{ environmentId: "pinned", origin: "https://pinned.example" }]);
  const unreadable = await resolveFleetTargets({
    pinnedJson: pinned,
    ref,
    bearer,
    nowUnixMs: 10,
    readKey: async () => "not-a-target-list",
  });
  expect(unreadable).toEqual({ source: "feed", targets: null });
});

it("rejects a bearer that would be copied into the state request", () => {
  expect(prepareFleetFeedSubscription({ ref, bearer: "short", nowUnixMs: 1 })).toBeNull();
  expect(
    prepareFleetFeedSubscription({
      ref: { ...ref, stateSetId: "capability-token-value" },
      bearer: "capability-token-value",
      nowUnixMs: 1,
    }),
  ).toBeNull();
});

it("reads the target list from one Connect JSON call and falls back on a failed status", async () => {
  const subscription = prepareFleetFeedSubscription({
    ref,
    bearer: "capability-token-value",
    nowUnixMs: 1,
  });
  if (subscription === null) throw new Error("subscription");
  const document = JSON.stringify([{ environmentId: "one", origin: "https://one.example" }]);
  const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
  const text = await readFleetFeedTargets({
    subscription,
    fetchImpl: async (url, init) => {
      requests.push({ url: String(url), init });
      return new Response(`{"entries":[${JSON.stringify({ value: document })}]} ${document}`);
    },
  });
  expect(text).toBe(document);
  expect(requests[0]?.url).toBe(
    "https://directory.example/liveplane.feed.v1.FeedService/Subscribe",
  );
  expect(String(requests[0]?.init?.body)).not.toContain("capability-token-value");
  expect(
    await readFleetFeedTargets({
      subscription,
      fetchImpl: async () => new Response("denied", { status: 403 }),
    }),
  ).toBeNull();
  expect(
    await readFleetFeedTargets({
      subscription,
      fetchImpl: async () => {
        throw new TypeError("offline");
      },
    }),
  ).toBeNull();
});

it("sends an enveloped request and reads the first streamed page's record value", async () => {
  const subscription = prepareFleetFeedSubscription({
    ref,
    bearer: "capability-token-value",
    nowUnixMs: 1,
  });
  if (subscription === null) throw new Error("subscription");
  const document = JSON.stringify([{ environmentId: "one", origin: "https://one.example" }]);
  const frame = (flags: number, value: unknown) => {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    const out = new Uint8Array(5 + bytes.byteLength);
    out[0] = flags;
    new DataView(out.buffer).setUint32(1, bytes.byteLength);
    out.set(bytes, 5);
    return out;
  };
  const page = {
    page: {
      view: {
        entries: [
          {
            key: "t3.fleet.v1",
            record: { canonicalValue: btoa(JSON.stringify({ members: JSON.parse(document) })) },
          },
        ],
      },
      last: true,
    },
  };
  let sent: Uint8Array | undefined;
  const streamed = (...frames: Uint8Array[]) =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const item of frames) controller.enqueue(item);
          // Left open: a feed keeps streaming changes.
        },
      }),
      { headers: { "content-type": "application/connect+json" } },
    );
  expect(
    await readFleetFeedTargets({
      subscription,
      fetchImpl: async (_url, init) => {
        sent = init?.body as Uint8Array;
        return streamed(frame(0, page));
      },
    }),
  ).toBe(document);
  if (sent === undefined) throw new Error("body");
  expect(sent[0]).toBe(0);
  const length = new DataView(sent.buffer, sent.byteOffset).getUint32(1);
  expect(JSON.parse(new TextDecoder().decode(sent.subarray(5, 5 + length)))).toMatchObject({
    selector: { exactKeys: ["t3.fleet.v1"] },
  });
  expect(
    await readFleetFeedTargets({
      subscription,
      fetchImpl: async () =>
        streamed(frame(2, { error: { code: "unauthenticated", message: "denied" } })),
    }),
  ).toBeNull();
});

it("reads a page whose evidence repeats the record value", async () => {
  const subscription = prepareFleetFeedSubscription({
    ref,
    bearer: "capability-token-value",
    nowUnixMs: 1,
  });
  if (subscription === null) throw new Error("subscription");
  const document = JSON.stringify([{ environmentId: "one", origin: "https://one.example" }]);
  const record = { key: "t3.fleet.v1", canonicalValue: btoa(document) };
  // The live FeedService proves each entry: the same record appears in the view and the evidence.
  const page = {
    page: {
      view: { entries: [{ key: "t3.fleet.v1", record }] },
      evidence: [{ record }],
      last: true,
    },
  };
  const bytes = new TextEncoder().encode(JSON.stringify(page));
  const frame = new Uint8Array(5 + bytes.byteLength);
  new DataView(frame.buffer).setUint32(1, bytes.byteLength);
  frame.set(bytes, 5);
  expect(
    await readFleetFeedTargets({
      subscription,
      fetchImpl: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(frame);
            },
          }),
          { headers: { "content-type": "application/connect+json" } },
        ),
    }),
  ).toBe(document);
});
