import type { ProviderBurnRoute } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

/** Routes a thread can run on: ready and selectable, pay-as-you-go included only when chosen. */
export function choosableRoutes(
  routes: ReadonlyArray<ProviderBurnRoute>,
): ReadonlyArray<ProviderBurnRoute> {
  return routes.filter((route) => route.selectable && route.setup.state === "ready");
}

/** The route choice beside the model: only where the subscription has more than one way to pay. */
export function RouteChoice({
  routes,
  value,
  onChange,
}: {
  readonly routes: ReadonlyArray<ProviderBurnRoute>;
  readonly value: string | undefined;
  readonly onChange: (routeId: string) => void;
}) {
  const gt = useGT();
  const choices = choosableRoutes(routes);
  if (choices.length < 2) return null;
  const current = choices.find((route) => route.id === value) ?? choices[0]!;
  return (
    <Select value={current.id} onValueChange={(routeId) => routeId && onChange(routeId)}>
      <SelectTrigger size="sm" aria-label={gt`Pays through`} className="w-40">
        <SelectValue>{current.label}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {choices.map((route) => (
          <SelectItem key={route.id} value={route.id}>
            {route.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
