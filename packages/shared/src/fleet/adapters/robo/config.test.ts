import { expect, it } from "vite-plus/test";

import { fleetRoboConfigFromValue, parseFleetRoboConfig } from "./config.ts";

const config = {
  issuer: "https://auth-test.robo.ai",
  clientId: "t3-test-desktop",
  audience: "https://t3-test.robo.ai",
};
const valid = JSON.stringify(config);

it("accepts an exact https issuer and audience", () => {
  expect(parseFleetRoboConfig(valid)).toEqual(config);
  expect(fleetRoboConfigFromValue(config)).toEqual(config);
});

it("treats an empty document as unconfigured", () => {
  expect(parseFleetRoboConfig("")).toBeNull();
  expect(parseFleetRoboConfig("  ")).toBeNull();
});

it("rejects credentials, paths, and extra fields", () => {
  expect(parseFleetRoboConfig("not-json")).toBeNull();
  expect(
    parseFleetRoboConfig(
      JSON.stringify({ ...config, issuer: "https://user:secret@auth-test.robo.ai" }),
    ),
  ).toBeNull();
  expect(
    parseFleetRoboConfig(JSON.stringify({ ...config, issuer: "https://auth-test.robo.ai/path" })),
  ).toBeNull();
  expect(parseFleetRoboConfig(valid.slice(0, -1) + ',"token":"x"}')).toBeNull();
  expect(fleetRoboConfigFromValue([config])).toBeNull();
});
