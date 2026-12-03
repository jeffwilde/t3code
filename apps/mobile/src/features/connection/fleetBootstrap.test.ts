import { describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({ bootstrap: null as unknown }));
vi.mock("./clientInstallation", () => ({ readClientBootstrap: () => mocks.bootstrap }));

import type { ClientBootstrap } from "@t3tools/contracts";

import { fleetBootstrapAdapters, installationFleetAdapters } from "./fleetBootstrap";

const ref = {
  audience: "https://directory.example",
  exactKeys: ["fleet.v1"],
  governingAuthorityId: "owner",
  liveplaneId: "home",
  stateSetId: "fleet",
};

// The shape an installation ships: extra keys the client does not use, ports as numbers.
const bootstrap: ClientBootstrap = {
  schemaVersion: 1,
  ownerIdentity: {
    kind: "robo",
    config: {
      issuer: "https://id.example",
      clientId: "desktop",
      audience: "https://t3.example",
      jwksUrl: "https://id.example/jwks.json",
      ownerGrant: { role: "owner", service: "t3:owner", clients: ["desktop"] },
    },
  },
  directory: {
    kind: "liveplane",
    config: {
      ref,
      pinnedMembers: [
        { environmentId: "env-a", origin: "https://a.example:8445" },
        { environmentId: "env-b", origin: "https://b.example:8445" },
      ],
    },
  },
  pairing: {
    kind: "attach-service",
    config: { label: "Fleet", localPort: 3775, path: "/v1/fleet/attach", port: 8446 },
  },
};

describe("fleetBootstrapAdapters", () => {
  it("maps each adapter reference onto the client adapter", () => {
    expect(fleetBootstrapAdapters(bootstrap)).toEqual({
      robo: { issuer: "https://id.example", clientId: "desktop", audience: "https://t3.example" },
      directory: {
        ref,
        pinnedJson: JSON.stringify([
          { environmentId: "env-a", origin: "https://a.example:8445" },
          { environmentId: "env-b", origin: "https://b.example:8445" },
        ]),
      },
      attachService: { port: "8446", path: "/v1/fleet/attach" },
    });
  });

  it("turns everything off without a bootstrap", () => {
    expect(fleetBootstrapAdapters(null)).toEqual({
      robo: null,
      directory: null,
      attachService: null,
    });
  });

  it("ignores adapter kinds this client does not implement", () => {
    expect(
      fleetBootstrapAdapters({
        schemaVersion: 1,
        ownerIdentity: { kind: "other", config: {} },
        directory: { kind: "dns", config: {} },
        pairing: { kind: "qr" },
      }),
    ).toEqual({ robo: null, directory: null, attachService: null });
  });

  it("keeps a directory with only a pin, and drops an unusable reference", () => {
    const adapters = fleetBootstrapAdapters({
      schemaVersion: 1,
      directory: {
        kind: "liveplane",
        config: {
          ref: { liveplaneId: "missing fields" },
          pinnedMembers: [{ environmentId: "env-a", origin: "https://a.example" }],
        },
      },
    });
    expect(adapters.directory).toEqual({
      ref: null,
      pinnedJson: JSON.stringify([{ environmentId: "env-a", origin: "https://a.example" }]),
    });
  });

  it("refuses an attach service on a port that is not a port", () => {
    expect(
      fleetBootstrapAdapters({
        schemaVersion: 1,
        pairing: { kind: "attach-service", config: { port: 70_000, path: "/attach" } },
      }).attachService,
    ).toBeNull();
  });

  it("refuses an owner identity whose issuer is not an https origin", () => {
    expect(
      fleetBootstrapAdapters({
        schemaVersion: 1,
        ownerIdentity: {
          kind: "robo",
          config: { issuer: "http://id.example", clientId: "app", audience: "https://t3.example" },
        },
      }).robo,
    ).toBeNull();
  });
});

describe("installationFleetAdapters", () => {
  it("reads the bundled bootstrap once", () => {
    mocks.bootstrap = bootstrap;
    const first = installationFleetAdapters();
    mocks.bootstrap = null;
    expect(installationFleetAdapters()).toBe(first);
    expect(first.robo?.audience).toBe("https://t3.example");
  });
});
