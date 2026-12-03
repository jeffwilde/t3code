import { Link } from "@tanstack/react-router";
import { T } from "gt-react";

import { APP_DISPLAY_NAME } from "~/branding";
import { isElectron } from "../../env";
import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

/** Home before any host is connected: the agents run on fleet hosts, never on this device. */
export function FleetEmptyState() {
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b border-border">
          <span className="text-sm font-medium text-foreground md:text-muted-foreground/60">
            {APP_DISPLAY_NAME}
          </span>
        </WorkspacePageHeader>
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>
              <T>No host connected</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>Your agents run on your fleet's hosts. Pair a host to reach them from here.</T>
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button render={<Link to="/settings/connections" />} size="sm">
              <T>Add a host</T>
            </Button>
          </EmptyContent>
        </Empty>
      </div>
    </SidebarInset>
  );
}
