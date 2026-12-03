# Mistral

Mistral has two separate allowances. A connection spends one of them. The other stays on its own row.

- **Vibe allowance.** Mistral's own harness, `vibe-acp`, spends this pool. The ACP Registry agent `mistral-vibe` stays available when you point ACP at that binary yourself. It spends this same pool.
- **API allowance.** From 1 December 2026, a third-party harness spends this pool. OpenCode, and any similar harness, selects it with the binding below. A turn that selects one of those models spends the API allowance, not the Vibe allowance.

T3 Code reads both from `GET https://api.mistral.ai/v1/billing/budget`. Each budget reports `usage_percentage`, `initial_budget`, `currency`, `reset_at`, and `payg_enabled`. The published budget has no remaining field. When both `initial_budget` and `usage_percentage` are numbers, the remaining amount is `initial_budget * (1 - usage_percentage / 100)`. A `remaining` or `remaining_budget` field on a live body wins over that derivation. `payg_enabled` is a flag, not a balance. The endpoint does not return an overage cap or a pay-as-you-go balance, so those are not shown. Any other object in the body with a usage percentage or an initial budget is shown as its own row.

`GET https://api.mistral.ai/v1/billing/subscription` supplies the plan name. The plan name is shown as returned. A live read on 1 December 2026 returned `INDIVIDUAL`.

## Set up Mistral

1. Install [Mistral Vibe](https://github.com/mistralai/mistral-vibe) so `vibe-acp` is on the server `PATH`, or set **Binary path**. The API allowance connection does not need the binary. The Nix package is `mistral-vibe`. It provides both `vibe` and `vibe-acp`.
2. Open **Settings → Providers**, enable **Mistral**, and choose **Allowance**:
   - **Vibe allowance** runs `vibe-acp` with no extra arguments. Sign in through **Mistral AI Studio**. That stores the Vibe & Studio subscription credential in the OS keyring, or in `~/.vibe/.env` when the host has no keyring. Threads ask for approval. Plan mode, Auto, and Full access are not offered. Cancel waits for Vibe to finish the open turn with stop reason `cancelled`. A later turn in the same thread loads the Vibe session.
   - **API allowance** does not start `vibe-acp`. Put a direct API key in `MISTRAL_API_KEY`. The field is stored as a secret. This connection publishes the model catalog from `GET /v1/models` and the harness binding below. Start the thread in OpenCode, or a similar harness, and select a Mistral model.

`MISTRAL_API_KEY` is not sent to `vibe-acp`. Vibe prefers a process environment key over the subscription credential, so leaving it set would silently spend the direct API credential. The key can still be present on the server to read the monthly dollar rows. Vibe's `auth/status` method reports which credential is active. It does not include those dollar amounts.

Sign-in uses Vibe's ACP method `browser-auth-delegated`. Start returns an attempt id, an expiry time, and the Studio URL. Complete polls that attempt. Vibe 3.1.5 has no cancel method: cancelling sign-in stops the `vibe-acp` process and abandons the attempt. A denial in the browser, or an expired attempt, is a failed sign-in with a distinct message. Success leaves the subscription credential for the next `vibe-acp` turn.

Both rows appear under **Usage → Limits**, in thread details for the Mistral connection, and on the mobile subscription widget when the account returns them. The row text says which pool that connection spends. An OpenCode thread shows the API row for the model it selected. The remaining amount is shown when it can be derived or when the endpoint reports one.

The Vibe connection offers **Vibe default**. That slug is not sent to `vibe-acp`, so Vibe chooses the model. The API connection's models are the chat models from `GET /v1/models` whose id matches the name, with chat completion enabled and no deprecation. Alias ids are omitted.

## Bind the API allowance to another harness

The same binding serves OpenCode and a similar harness. It uses base URL `https://api.mistral.ai/v1`, API key `{env:MISTRAL_API_KEY}`, and `spendPool` `api`. Change the base URL in the block below when the API is not that public endpoint. The spend pool stays `api`.

OpenCode reads the models from `opencode.json` (or `opencode.jsonc`). Add the provider, then refresh OpenCode. A thread model id looks like `mistral/codestral-2508`.

```json
{
  "provider": {
    "mistral": {
      "npm": "@ai-sdk/mistral",
      "options": {
        "baseURL": "https://api.mistral.ai/v1",
        "apiKey": "{env:MISTRAL_API_KEY}"
      },
      "models": {
        "codestral-2508": { "name": "codestral-2508" }
      }
    }
  }
}
```

Replace the model map with the models the Mistral provider lists after a refresh. A similar harness uses the same base URL, the same environment variable, and those model ids. Its spend pool is `api`.

`vibe-acp` is not that configuration. A connection whose allowance is Vibe, including the ACP Registry agent, spends the Vibe allowance even if the model id looks like an API model.
