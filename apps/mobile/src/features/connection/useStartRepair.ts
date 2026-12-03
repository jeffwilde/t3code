import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId, RepairDescriptor } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import { projectEnvironment } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  createNewTaskDraft,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";

/**
 * "Fix": the host writes a repair prompt for its installation, and a draft thread opens with it in
 * the installation's config repository, or a scratch project when there is none.
 */
export function useStartRepair() {
  const navigation = useNavigation();
  const gt = useGT();
  const selectDetail = useSelectWorkspaceDetail();
  const prepare = useAtomCommand(serverEnvironment.prepareFleetRepair, { reportFailure: false });
  const openScratch = useAtomCommand(projectEnvironment.openScratch, { reportFailure: false });

  const fail = (failure: unknown) =>
    Dialog.alert(
      gt`Could not start the fix`,
      failure instanceof Error
        ? (errorDisplayMessage(failure, m) ?? failure.message)
        : gt`The host could not prepare it.`,
    );
  const activeRoute = () => {
    const state = navigation.getState();
    return state?.routes[state.index];
  };

  return async (
    environmentId: EnvironmentId,
    descriptor: RepairDescriptor,
    scope: "fleet" | "host" = "host",
  ) => {
    const startRoute = activeRoute();
    const prepared = await prepare({ environmentId, input: { descriptor, scope } });
    if (prepared._tag === "Failure") {
      if (!isAtomCommandInterrupted(prepared)) fail(squashAtomCommandFailure(prepared));
      return;
    }
    const ref = prepared.value.projectRef;
    let projectId: ProjectId;
    if (ref.kind === "config-repository") {
      projectId = ref.projectId;
    } else {
      const scratch = await openScratch({ environmentId: ref.environmentId, input: {} });
      if (scratch._tag === "Failure") {
        if (!isAtomCommandInterrupted(scratch)) fail(squashAtomCommandFailure(scratch));
        return;
      }
      projectId = scratch.value.id;
    }
    try {
      await waitForComposerDraftsLoaded();
    } catch {
      fail(undefined);
      return;
    }
    // Leave the user where they went if they moved on while the host prepared the fix.
    if (activeRoute()?.key !== startRoute?.key) return;
    const draftId = createNewTaskDraft({ environmentId: ref.environmentId, projectId });
    setComposerDraftText(draftId, prepared.value.prompt);
    selectDetail({
      name: "Thread",
      params: {
        draft: {
          environmentId: ref.environmentId,
          projectId,
          title: gt({ context: "draft thread title" })`Fix`,
          draftId,
        },
      },
    });
  };
}
