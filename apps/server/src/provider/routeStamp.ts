import type { ModelSelection, ProviderInstanceConfig, ServerProvider } from "@t3tools/contracts";
import {
  harnessRoutesOf,
  routeForModel,
  slugOnRoute,
} from "@t3tools/provider-core/server/harnessRoutes";
import { planRouteId } from "@t3tools/shared/subscriptionRoutes";

/**
 * A new chat carries the way it pays from the start: its own pick, else the agent's default for
 * new chats. Changing that default later never moves the chat. In OpenCode and Pi the route is the
 * provider id of the model, so a default route of the model's family also moves the model there.
 */
export function stampNewChatRoute(
  selection: ModelSelection,
  provider: ServerProvider | undefined,
  instance: Pick<ProviderInstanceConfig, "defaultRouteId"> | undefined,
): ModelSelection {
  if (provider?.burnRoutes !== true) return selection;
  const harness = harnessRoutesOf(provider);
  if (harness.length > 0) {
    const model =
      selection.routeId === undefined
        ? slugOnRoute(
            harness,
            selection.model,
            instance?.defaultRouteId,
            provider.models.map((entry) => entry.slug),
          )
        : selection.model;
    const route = selection.routeId ?? routeForModel(harness, model)?.id;
    return { ...selection, model, ...(route === undefined ? {} : { routeId: route }) };
  }
  if (selection.routeId !== undefined) return selection;
  return { ...selection, routeId: instance?.defaultRouteId ?? planRouteId(provider.usageLimits) };
}
