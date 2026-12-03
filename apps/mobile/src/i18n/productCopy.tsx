import type { ComponentProps } from "react";
import { T as BaseT, useGT as useGTBase, useMessages as useMessagesBase } from "gt-react-native";

import { brand } from "./brandCopy";

export {
  GTProvider,
  Plural,
  Var,
  decodeOptions,
  getReactI18nCache,
  gtFallback,
  initializeGT,
  msg,
  useLocale,
} from "gt-react-native";

export { brand };

function branded(value: unknown): unknown {
  return typeof value === "string" ? brand(value) : value;
}

/** Same translator as gt-react-native, with the fleet product name applied to the result. */
export function useGT(): ReturnType<typeof useGTBase> {
  const gt = useGTBase();
  return ((...args: Parameters<typeof gt>) => branded(gt(...args))) as ReturnType<typeof useGTBase>;
}

/** Same resolver as gt-react-native, with the fleet product name applied to the result. */
export function useMessages(): ReturnType<typeof useMessagesBase> {
  const resolve = useMessagesBase();
  return ((...args: Parameters<typeof resolve>) => branded(resolve(...args))) as ReturnType<
    typeof useMessagesBase
  >;
}

/** Plain-string sentences keep their translation, then take the fleet product name. */
export function T(props: ComponentProps<typeof BaseT>) {
  const gt = useGTBase();
  if (typeof props.children === "string") {
    const translated = gt(props.children);
    return <>{typeof translated === "string" ? brand(translated) : translated}</>;
  }
  return <BaseT {...props} />;
}
