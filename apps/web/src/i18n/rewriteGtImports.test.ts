import { describe, expect, it } from "vite-plus/test";

import { rewriteGtImports } from "../../vite/rewriteGtImports.mjs";

const rewrite = (code: string) => rewriteGtImports(code, "gt-react", "~/i18n/productCopy");

describe("rewriteGtImports", () => {
  it("moves T, useGT and useMessages when gt-react is not the first import", () => {
    const code = [
      'import type { ReactNode } from "react";',
      'import { msg, T, useGT, Var } from "gt-react";',
      "",
    ].join("\n");
    expect(rewrite(code)).toBe(
      [
        'import type { ReactNode } from "react";',
        'import { msg, Var } from "gt-react";',
        'import { T, useGT } from "~/i18n/productCopy";',
        "",
      ].join("\n"),
    );
  });

  it("rewrites a multi-line import list", () => {
    const code = [
      'import { cn } from "~/lib/utils";',
      "import {",
      "  T,",
      "  useMessages,",
      '} from "gt-react";',
    ].join("\n");
    expect(rewrite(code)).toBe(
      [
        'import { cn } from "~/lib/utils";',
        'import { T, useMessages } from "~/i18n/productCopy";',
      ].join("\n"),
    );
  });

  it("leaves type-only imports and other packages alone", () => {
    const code = [
      'import type { Msg } from "gt-react";',
      'import { T } from "gt-react-native";',
      'import { msg, type Msg as M } from "gt-react";',
    ].join("\n");
    expect(rewrite(code)).toBe(code);
  });
});
