import { useGT } from "gt-react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { SettingsSection } from "../settings/settingsLayout";
import { useAppFleetClient } from "./appFleetClient";
import { ChangesSettings } from "./ChangesSettings";
import { FleetArea } from "./FleetArea";
import { FleetClientContext } from "./fleetClient";

/** Settings for the fleet as a whole: its hosts and agents, and how agents' changes reach it. */
export function FleetSettingsSection() {
  const gt = useGT();
  const client = useAppFleetClient();
  const coordinator = usePrimaryEnvironmentId();
  return (
    <>
      <SettingsSection id="fleet" title={gt`Fleet`}>
        <div className="p-4">
          <FleetArea />
        </div>
      </SettingsSection>
      {client !== null && coordinator !== null ? (
        <SettingsSection id="fleet-changes" title={gt`Changes`}>
          <div className="p-4">
            <FleetClientContext value={client}>
              <ChangesSettings coordinator={coordinator} />
            </FleetClientContext>
          </div>
        </SettingsSection>
      ) : null}
    </>
  );
}
