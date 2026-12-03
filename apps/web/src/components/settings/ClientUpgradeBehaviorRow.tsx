import { T, useGT } from "../../i18n/productCopy";

import { fleetPrivateWeb } from "../../fleetPrivate";
import { useDesktopUpdateState } from "../../state/desktopUpdate";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";

/**
 * Fleet desktop choice for a newer RoboCode. The session servers stay where they are.
 * A build that names a break against one of them does not install.
 */
export function ClientUpgradeBehaviorRow() {
  const gt = useGT();
  const updateState = useDesktopUpdateState();
  const setBehavior = window.desktopBridge?.setClientUpdateBehavior;
  if (!fleetPrivateWeb || setBehavior === undefined) return null;

  const behavior = updateState?.clientUpdateBehavior ?? "automatic";
  return (
    <SettingsRow
      devicePreference
      title={gt("App updates")}
      description={gt(
        "Automatic installs when this window is idle, and waits with a notice while you are using it. Delayed waits for a click even when idle. Manual waits until you ask to download. A version that would break a session server still running on this fleet stays uninstalled.",
      )}
      control={
        <Select
          value={behavior}
          onValueChange={(value) => {
            if (value === "automatic" || value === "delayed" || value === "manual") {
              void setBehavior(value);
            }
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={gt("App updates")}>
            <SelectValue>
              {behavior === "delayed"
                ? gt("Delayed")
                : behavior === "manual"
                  ? gt("Manual")
                  : gt("Automatic")}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem hideIndicator value="automatic">
              <T>Automatic</T>
            </SelectItem>
            <SelectItem hideIndicator value="delayed">
              <T>Delayed</T>
            </SelectItem>
            <SelectItem hideIndicator value="manual">
              <T>Manual</T>
            </SelectItem>
          </SelectPopup>
        </Select>
      }
    />
  );
}
