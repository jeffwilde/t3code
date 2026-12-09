# Usage and limits

Track token usage, cache hit rates, estimated API-equivalent costs, and pooled subscription quotas across all connected environments.

- **Open Usage**: Click **Usage** in the sidebar, press `mod+u` (web/desktop outside terminals), or pick **Usage** on mobile.
- **Quick shortcuts** (web/desktop on Usage): `C` (Cost), `T` (Tokens), `L` (Limits), `mod+Shift+1/2/3/4` (24h / 7d / 30d / 90d), `Esc` (back).

## Understand your usage

Usage aggregates history across Codex, Claude Code, Grok Build, OpenCode, Antigravity, Pi, and Muse Code from your selected environments. Estimates reflect API-equivalent rates (not your subscription bill); **Premium** shows Fast/Ultrafast surcharge, and **Other** shows unsplit provider-reported costs.

- **Usage access**: T3 Code reads an agent's local history only for agents you have turned on and allowed. The first time you open Usage, it asks which agents to include; change your answer per agent in **Settings → Providers → Usage access** (web/desktop). Grok Build and OpenCode Go limits, Claude reset credits, and matching Claude limits to your account read the agent's sign-in, so they also wait for this permission.
- **Retention**: Servers keep scanned usage history for **92 days** by default (preserving Claude history after Claude's 30-day cleanup). Change `usageHistoryRetentionDays` in `<t3-home>/userdata/settings.json` (e.g. `365` or `"unlimited"`; views show up to 90 days).
- **Legacy Grok Build ACP**: Usage history stays visible for instances previously granted usage access.
- **Custom data directories**: Honors `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `GROK_HOME`, `PI_CODING_AGENT_DIR` / `PI_CODING_AGENT_SESSION_DIR`, `OPENCODE_DATA_DIR`, `ANTIGRAVITY_DATA_DIR`, and `XDG_DATA_HOME` (Muse). Use absolute or `~/` paths. Set `T3CODE_HOST_ID` to pin a container's host identity.
- **Exclusions**: Codex and Claude Code 2.0.63+ text-generation runs (titles, commits, PR text, review guides) are not included.

## Custom model prices and filtering

- **Custom prices & model mapping**: Open the environment dropdown on **Usage → Model prices** (or click **Set price** on an unpriced model) to set USD per million input/output/cache tokens, or set **Map to** to merge a preview/alias model ID into a target model's totals.
- **Filter models**: Add `usageModelFilter` to `<t3-home>/userdata/settings.json` (applied before **Map to**):

```json
{
  "usageModelFilter": {
    "include": [{ "provider": "claude", "model": "orbit-1" }, { "model": "orbit-2" }],
    "exclude": [{ "model": "drift-9" }]
  }
}
```

## Subscription limits

**Usage → Limits** pools subscription quotas per provider across connected environments and hubs (deduplicating the same account signed in on multiple machines).

- **In chat**: Run `/usage-limits` in the composer to view the current model's snapshot without running the agent, or enable **Settings → Appearance → Thread details → Usage limits** (web/desktop). Drag the grip at an item's left edge to move it on the thread details card.
- **Reset credits**: Click an account segment/row to inspect plan details and redeem banked Codex/Claude reset credits via **Use reset** (Claude resets unavailable on macOS Keychain logins).
- **Codex credits**: The Codex balance is a count, shown as "N credits". It is not a dollar amount, and it is not the included API allowance.
- **Claude plan limits**: Weekly and model windows (such as Weekly · Fable) are read by a host signed in with the full Claude login, along with a session window when the provider reports one. A window the provider does not report is left off the page. That is a reading, not an error. When no connected host has those windows, Usage → Limits says "Claude plan limits need one host signed in with the full Claude login." **Sign in** starts that login on a reachable Linux host. Reset credits are read from that Linux sign-in.
- **Provider notes**:
  - **OpenCode**: OpenCode 2 servers with usage reporting show Go allowances and Console budgets for the connected workspace. Local servers can also report Go usage from a Go API key (`OPENCODE_API_KEY`).
  - **Grok Build**: Reports monthly Auto + API quotas via `CURSOR_AUTH_TOKEN` or default-endpoint sign-in/`CURSOR_API_KEY`.
  - **Antigravity**: Google sign-ins report the Gemini and Claude/GPT 5-hour and weekly limits through `agy usage`, which needs Antigravity 1.5.22 or newer. The same Google account is not matched across environments, so it can appear once per environment.
  - **Muse Code**: Reports session/weekly limits after running in a thread (not persisted across restarts).
  - **Mistral**: Reports **Included Vibe usage** and **Included API usage** as separate monthly rows, with each pool's remaining amount and reset. A Vibe sign-in is enough to show both rows; a Mistral AI Studio API key is not required for the reading. A `vibe-acp` connection spends the Vibe & Studio subscription. OpenCode, or a similar harness, spends Included API usage when it selects a Mistral model. See [Mistral](./providers-mistral.md).
  - Pure API-key accounts generally do not report subscription limits.
- **Mobile widget**: Add the **Subscription usage** widget on iOS or Android to monitor Codex and Claude quotas, and Mistral when that account reports an allowance, from your home screen. The compact widget includes the included API row when a provider reports one.
- **Missing sign-in**: On Android, Usage names the host that is not signed in and opens Providers. **Sign in** starts Codex device-code login only when that host advertises it, then opens the provider page in the system browser. A managed Codex host does not offer that step, and the phone does not start its localhost callback. Claude sign-in starts Claude Code on the selected host and opens its page in the phone browser. A one-time code is typed into that same host prompt when the phone can show it; otherwise the attempt keeps running and the phone does not offer a code field. Mistral Vibe sign-in starts only when that host reports a Vibe subscription and advertises Mistral AI Studio. The phone opens that https page in the system browser. There is no callback field and no code field. Included allowance is a usage meter for an account that is already signed in, and only when that provider reports the amount. An API key, including Mistral's host-held key, is not a subscription account and is not copied to another host.
- **Included API**: A ChatGPT or Codex subscription can include a monthly API allowance that is separate from the 5-hour and weekly plan windows. When the provider reports that balance, **Usage → Limits**, thread details, and the mobile widget show it on its own row, labeled **Included API**, with the remaining amount. If the balance is unlimited, the row says so. If the account has the allowance but no amount, the row stays and does not invent a number. The **Monthly credit limit** is the spend cap and stays its own row. Plan windows do not replace or clear the included API row.
- **Claude overage**: Claude extra usage and spend stay the **Monthly spend** cap. That cap is not the included API grant. The usage response T3 reads has no field for Claude's included monthly API credits, so Usage does not show that row.
- **Spend the included allowance from another harness**: Add `includedApiAllowances` to `<t3-home>/userdata/settings.json`. Each entry names the subscription (`codex` or `claude`) and a provider. Add `modelIds` to bind only those models; omit it to bind the whole provider. The same list works for any harness, including OpenCode.

```json
{
  "includedApiAllowances": [
    {
      "source": "codex",
      "providerInstanceId": "opencode",
      "modelIds": ["openai/gpt-5"]
    }
  ]
}
```

A turn on a bound model draws that included allowance. It does not draw the Codex 5-hour or weekly window, or the Claude Code session or weekly window. A Codex or Claude Code turn still draws its plan windows, and an exhausted included API row does not block those turns. An exhausted plan window does not move the thread onto a key-backed route. A stored API key is not an included allowance.

## Connect a CLIProxyAPI hub

Open **Settings → Providers → Usage providers → Add hub**, choose the environment, and enter the hub URL and management key. Pools Codex, Claude, and Grok accounts under **Usage → Limits** (including Codex **Use reset**). Configure the provider's endpoint to the same URL if you want threads to display that hub's limits.

## Connect an HTTP quota source

Open **Settings → Providers → Usage providers → Add HTTP source** with a GET endpoint (and optional bearer token) returning:

```json
{
  "version": 1,
  "accounts": [
    {
      "id": "primary",
      "label": "My coding plan",
      "providerInstanceId": "work-codex",
      "windows": [
        {
          "id": "monthly",
          "kind": "monthly",
          "label": "Monthly budget",
          "usedPercent": 35,
          "resetsAt": "2026-12-01T00:00:00Z"
        }
      ]
    }
  ]
}
```

`kind` is `session`, `weekly`, `monthly`, or `other`. Setting `providerInstanceId` binds the quota windows to that instance's thread details card.
