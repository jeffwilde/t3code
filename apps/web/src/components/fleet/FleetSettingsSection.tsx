import { useGT } from "gt-react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { SettingsSection } from "../settings/settingsLayout";
import { useAppFleetClient } from "./appFleetClient";
import { ChangesSettings } from "./ChangesSettings";
import { FleetClientContext } from "./fleetClient";

/** How agents' changes reach the hosts. RoboCode shows it under Maintenance. */
export function FleetChangesSettingsSection() {
  const gt = useGT();
  const client = useAppFleetClient();
  const coordinator = usePrimaryEnvironmentId();
  if (client === null || coordinator === null) return null;
  return (
    <SettingsSection id="fleet-changes" title={gt`How changes roll out`}>
      <div className="p-4">
        <FleetClientContext value={client}>
          <ChangesSettings coordinator={coordinator} />
        </FleetClientContext>
      </div>
    </SettingsSection>
  );
}
