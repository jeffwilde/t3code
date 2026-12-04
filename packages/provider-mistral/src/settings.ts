import {
  CustomModelSetting,
  makeBinaryPathSetting,
  makeProviderSettingsSchema,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const MistralAllowance = Schema.Literals(["vibe", "api"]);
export type MistralAllowance = typeof MistralAllowance.Type;

export const MistralSettings = makeProviderSettingsSchema(
  {
    // On by default, like Codex and Claude; an explicit off stays off.
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(true)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    allowance: MistralAllowance.pipe(
      Schema.withDecodingDefault(Effect.succeed("vibe")),
      Schema.annotateKey({
        title: "Allowance",
        description:
          "Vibe runs Mistral's own harness and spends the Vibe allowance. API publishes models for another harness, such as OpenCode, and spends the API allowance.",
        providerSettingsForm: {
          control: "select",
          options: [
            { value: "vibe", label: "Vibe allowance" },
            { value: "api", label: "API allowance" },
          ],
        },
      }),
    ),
    binaryPath: makeBinaryPathSetting("vibe-acp").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to vibe-acp. Used only when this connection spends the Vibe allowance.",
        providerSettingsForm: { placeholder: "vibe-acp", clearWhenEmpty: "omit" },
      }),
    ),
    customModels: Schema.Array(CustomModelSetting).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["allowance", "binaryPath"],
  },
);
export type MistralSettings = typeof MistralSettings.Type;
