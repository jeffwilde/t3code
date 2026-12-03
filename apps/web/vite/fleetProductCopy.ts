import type { Plugin } from "vite-plus";

import { rewriteGtImports } from "./rewriteGtImports.mjs";

/** Brand translated product names without rewriting catalog source strings. */
export function fleetProductCopyPlugin(): Plugin {
  return {
    name: "t3code:fleet-product-copy",
    enforce: "pre",
    transform(code, id) {
      const normalized = id.replaceAll("\\", "/");
      if (!normalized.includes("/apps/web/src/")) return null;
      if (normalized.includes("productCopy.tsx") || normalized.includes("/i18n/")) return null;
      if (normalized.includes(".test.") || normalized.includes(".spec.")) return null;
      if (!code.includes("gt-react")) return null;
      const next = rewriteGtImports(code, "gt-react", "~/i18n/productCopy");
      if (next === code) return null;
      return { code: next, map: null };
    },
  };
}
