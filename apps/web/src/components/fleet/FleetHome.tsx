import type { ScopedProjectRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { isElectron } from "../../env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { completeOnboarding } from "../../onboarding/firstRun";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

type Phase = "checking" | "signed-out" | "signing-in" | "ready";

/**
 * The fleet client's first screen: sign in with the installation's owner identity when this app
 * has one, then the fleet's hosts and agents. The client runs no agents of its own.
 */
export function FleetHome({
  onDone,
}: {
  readonly onDone: (projectRef?: ScopedProjectRef) => void | Promise<void>;
}) {
  const gt = useGT();
  const [phase, setPhase] = useState<Phase>(
    window.desktopBridge?.fleetSession === undefined ? "ready" : "checking",
  );
  const [failed, setFailed] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reads the desktop shell's saved owner session once.
  useEffect(() => {
    const session = window.desktopBridge?.fleetSession;
    if (session === undefined) return;
    let stopped = false;
    void session()
      .then((result) => {
        if (!stopped) setPhase(result.signedIn ? "ready" : "signed-out");
      })
      .catch(() => {
        if (!stopped) setPhase("signed-out");
      });
    return () => {
      stopped = true;
    };
  }, []);

  const signIn = () => {
    const start = window.desktopBridge?.startFleetSignIn;
    if (start === undefined) return;
    setFailed(false);
    setPhase("signing-in");
    void start()
      .then((result) => {
        setFailed(!result.ok);
        setPhase(result.ok ? "ready" : "signed-out");
      })
      .catch(() => {
        setFailed(true);
        setPhase("signed-out");
      });
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, gt`Welcome`)}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col gap-8 px-6 pt-16 pb-8 sm:pt-24">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">
              <T>Your fleet</T>
            </h1>
            {phase === "ready" ? (
              <>
                <p className="text-sm text-muted-foreground">
                  <T>
                    You are signed in. RoboCode connects to your hosts. Settings lists them under
                    Hosts, and their agents under Agents.
                  </T>
                </p>
                <div>
                  <Button onClick={() => void completeOnboarding().then(() => onDone())}>
                    <T>Continue</T>
                  </Button>
                </div>
              </>
            ) : (
              <div className="grid gap-3">
                <p className="text-sm text-muted-foreground">
                  {phase === "signing-in" ? (
                    <T>Continue in the browser. This window connects your hosts after that.</T>
                  ) : (
                    <T>Sign in to reach your fleet's hosts.</T>
                  )}
                </p>
                {failed ? (
                  <p role="alert" className="text-sm text-destructive">
                    <T>Sign-in did not finish. Try again.</T>
                  </p>
                ) : null}
                <div>
                  <Button disabled={phase !== "signed-out"} onClick={signIn}>
                    {phase === "signing-in" ? gt`Waiting for the browser…` : gt`Sign in`}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}
