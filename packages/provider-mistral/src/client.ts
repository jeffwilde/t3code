import { ProviderDriverKind } from "@t3tools/contracts";
import { defineProviderClient } from "@t3tools/provider-core/client";

import { MistralSettings } from "./settings.ts";

const MARK = "M4 20V4h3.2l4.8 8.2L16.8 4H20v16h-3.1V9.4L12.4 17h-.8L7.1 9.4V20H4z";

export const mistralClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("mistral"),
  label: "Mistral",
  featured: false,
  badgeLabel: "Early Access",
  settingsSchema: MistralSettings,
  environmentFields: [
    {
      name: "MISTRAL_API_KEY",
      label: "Mistral API key",
      description:
        "Direct Mistral API credential. It reads both allowance rows and spends the API allowance from another harness. Vibe mode does not send this key to vibe-acp.",
      placeholder: "Paste API key",
      sensitive: true,
    },
  ],
  icon: {
    viewBox: "0 0 24 24",
    fill: { light: "#FF6B1A", dark: "#FF6B1A" },
    paths: [{ d: MARK }],
  },
});
