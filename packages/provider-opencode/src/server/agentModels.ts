/**
 * OpenCode runs each agent and subagent on the model its config names (`agent.<name>.model`), and
 * a model's provider id is the credential it spends. RoboCode adds the user's per-agent choices to
 * the config OpenCode starts with, over any `agent` entries already there.
 */
export function withOpenCodeAgentModels<E extends Readonly<Record<string, string | undefined>>>(
  environment: E,
  agentModels: Readonly<Record<string, string>> | undefined,
): E {
  const chosen = Object.entries(agentModels ?? {}).filter(
    ([name, model]) => name.trim().length > 0 && model.includes("/"),
  );
  if (chosen.length === 0) return environment;
  let config: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(environment.OPENCODE_CONFIG_CONTENT ?? "{}");
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed))
      config = parsed as Record<string, unknown>;
  } catch {
    // An unreadable config is OpenCode's to report; the agent models still apply.
  }
  const agents =
    config.agent !== null && typeof config.agent === "object" && !Array.isArray(config.agent)
      ? (config.agent as Record<string, unknown>)
      : {};
  const merged: Record<string, unknown> = { ...agents };
  for (const [name, model] of chosen) {
    const existing = agents[name];
    merged[name] = {
      ...(existing !== null && typeof existing === "object" ? existing : {}),
      model,
    };
  }
  return {
    ...environment,
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config, agent: merged }),
  };
}
