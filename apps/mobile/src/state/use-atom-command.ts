import { RegistryContext } from "@effect/atom-react";
import {
  type AtomCommand,
  type AtomCommandOptions,
  type AtomCommandResult,
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useContext } from "react";

import { recordCommandFailure } from "../features/observability/roboDiagnostics";

export function useAtomCommand<A, E, W>(
  command: AtomCommand<W, A, E>,
  options?: string | Omit<AtomCommandOptions, "signal">,
): (value: W, call?: Pick<AtomCommandOptions, "signal">) => Promise<AtomCommandResult<A, E>> {
  const registry = useContext(RegistryContext);
  const label = typeof options === "string" ? options : (options?.label ?? command.label);
  const reportFailure = typeof options === "string" ? true : (options?.reportFailure ?? true);
  const reportDefect = typeof options === "string" ? true : (options?.reportDefect ?? true);

  return async (value, call) => {
    const result = await runAtomCommand(registry, command, value, {
      label,
      reportFailure,
      reportDefect,
      ...call,
    });
    // Every failed command reaches Robo Shared Diagnostics as its error type, never its message.
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      recordCommandFailure({
        label,
        failure: squashAtomCommandFailure(result),
        outcomeUnknown: isAtomCommandOutcomeUnknown(result),
      });
    }
    return result;
  };
}
