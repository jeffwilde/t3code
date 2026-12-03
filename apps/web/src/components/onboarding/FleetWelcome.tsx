import type { EnvironmentId, ScopedProjectRef } from "@t3tools/contracts";
import { T, useGT } from "../../i18n/productCopy";
import { ChevronRightIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { isElectron } from "../../env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { completeOnboarding } from "../../onboarding/firstRun";
import { useProjects } from "../../state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { WelcomePage } from "./WelcomePage";

/**
 * Fleet first screen. Sign in with Robo is the offer.
 * The local agent setup stays underneath, closed until asked for.
 */
export function FleetWelcome({
  onDone,
}: {
  readonly onDone: (projectRef?: ScopedProjectRef) => void | Promise<void>;
}) {
  const gt = useGT();
  const { environments, isReady } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const projects = useProjects();
  const [phase, setPhase] = useState<"checking" | "signed-out" | "signing-in" | "ready">(
    "checking",
  );
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const session = window.desktopBridge?.fleetSession;
    if (session === undefined) {
      setPhase("signed-out");
      return;
    }
    let stopped = false;
    let attempts = 0;
    const look = () => {
      if (stopped || phaseRef.current === "signing-in" || phaseRef.current === "ready") return;
      void session()
        .then((result) => {
          if (stopped || phaseRef.current === "signing-in" || phaseRef.current === "ready") return;
          if (result.signedIn) {
            setPhase("ready");
            return;
          }
          attempts += 1;
          if (attempts >= 8) setPhase("signed-out");
          else window.setTimeout(look, 500);
        })
        .catch(() => {
          if (!stopped && phaseRef.current === "checking") setPhase("signed-out");
        });
    };
    look();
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
        if (result.ok) setPhase("ready");
        else {
          setFailed(true);
          setPhase("signed-out");
        }
      })
      .catch(() => {
        setFailed(true);
        setPhase("signed-out");
      });
  };

  const continueToApp = () => {
    void completeOnboarding().then(() => onDone());
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, gt("Welcome"))}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-6 pt-16 pb-8 sm:pt-24">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">
              <T>RoboCode</T>
            </h1>
            {phase === "ready" ? (
              <>
                <p className="mt-2 text-sm text-muted-foreground">
                  {isReady ? (
                    <T>Your computers</T>
                  ) : (
                    <T>Connecting your computers.</T>
                  )}
                </p>
                {environments.length > 0 ? (
                  <ul className="mt-8 flex flex-col gap-2">
                    {environments.map((environment) => {
                      const count = projects.filter(
                        (project) => project.environmentId === environment.environmentId,
                      ).length;
                      return (
                        <li
                          key={environment.environmentId}
                          className="flex items-center justify-between gap-3 rounded-lg border border-border/70 px-3 py-2.5"
                        >
                          <span className="min-w-0 truncate text-sm text-foreground">
                            {environment.label}
                          </span>
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {count > 0
                              ? gt("{count, plural, one {# project} other {# projects}}", { count })
                              : gt("No projects yet")}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                ) : isReady ? (
                  <p className="mt-8 text-sm text-muted-foreground">
                    <T>No computer has connected yet.</T>
                  </p>
                ) : null}
                <div className="mt-8">
                  <Button onClick={continueToApp}>
                    <T>Continue</T>
                  </Button>
                </div>
              </>
            ) : (
              <>
                <p className="mt-2 text-sm text-muted-foreground">
                  {phase === "signing-in" ? (
                    <T>Continue in the browser. This window connects your computers after that.</T>
                  ) : (
                    <T>Sign in with your Robo.ai account to access your RoboCode fleet.</T>
                  )}
                </p>
                {failed ? (
                  <p className="mt-3 text-sm text-destructive">
                    <T>Sign-in did not finish. Try again.</T>
                  </p>
                ) : null}
                <div className="mt-8">
                  <Button disabled={phase !== "signed-out"} onClick={signIn}>
                    {phase === "signing-in" ? gt("Waiting for the browser…") : gt("Sign in with Robo")}
                  </Button>
                </div>
              </>
            )}
            <LocalSetupSection environmentId={primaryEnvironmentId} onDone={onDone} />
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}

function LocalSetupSection({
  environmentId,
  onDone,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly onDone: (projectRef?: ScopedProjectRef) => void | Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const startWithoutComputer = () => {
    void completeOnboarding().then(() => onDone());
  };

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="mt-12">
      <CollapsibleTrigger className="group flex items-center gap-1.5 text-left text-sm text-muted-foreground hover:text-foreground">
        <ChevronRightIcon className="size-3.5 shrink-0 transition-transform group-data-panel-open:rotate-90" />
        <T>Set up this computer</T>
      </CollapsibleTrigger>
      <CollapsiblePanel>
        {open && environmentId !== null ? (
          <WelcomePage embedded environmentId={environmentId} onDone={onDone} />
        ) : open ? (
          <div className="pt-6">
            <p className="text-sm text-muted-foreground">
              <T>This computer's agents show up here once it is connected.</T>
            </p>
            <div className="mt-4">
              <Button variant="ghost-muted" onClick={startWithoutComputer}>
                <T>Start without an agent</T>
              </Button>
            </div>
          </div>
        ) : null}
      </CollapsiblePanel>
    </Collapsible>
  );
}
