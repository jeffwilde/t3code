import type { ProviderAuthInteraction, ProviderAuthResponse } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";

/**
 * One step of a sign-in a host is running, shown on the device the user holds. The host keeps
 * every credential; this only opens pages and sends back what the user types.
 */
export function FleetAuthStep({
  interaction,
  capture,
  pasteCallback,
  disabled,
  onOpen,
  onRespond,
  onCallback,
}: {
  readonly interaction: ProviderAuthInteraction;
  readonly capture: boolean;
  readonly pasteCallback: boolean;
  readonly disabled: boolean;
  readonly onOpen: (url: string) => void;
  readonly onRespond: (response: ProviderAuthResponse) => void;
  readonly onCallback: (callbackUrl: string) => void;
}) {
  const gt = useGT();
  const [values, setValues] = useState<Record<string, string>>({});
  const [draftFor, setDraftFor] = useState(interaction.id);
  // A new step starts with empty fields.
  const current = draftFor === interaction.id ? values : {};
  const update = (name: string, value: string) => {
    setDraftFor(interaction.id);
    setValues({ ...current, [name]: value });
  };

  switch (interaction.type) {
    case "browser":
      return (
        <div className="grid gap-2 text-sm">
          <p className="text-muted-foreground">
            {capture ? (
              <T>Finish signing in on the provider's page. This app picks up the result.</T>
            ) : (
              <T>Finish signing in on the provider's page.</T>
            )}
          </p>
          <div>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() =>
                interaction.requiresConsent
                  ? onRespond({ type: "browser", action: "accept" })
                  : onOpen(interaction.url)
              }
            >
              <T>Open sign-in page</T>
            </Button>
          </div>
          {pasteCallback ? (
            <form
              className="grid gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const callback = current.callback?.trim();
                if (callback) onCallback(callback);
              }}
            >
              <label className="grid gap-1">
                <T>When the page finishes, paste the address it ends on.</T>
                <Input
                  size="sm"
                  type="url"
                  autoComplete="off"
                  maxLength={16_384}
                  value={current.callback ?? ""}
                  disabled={disabled}
                  onChange={(event) => update("callback", event.target.value)}
                />
              </label>
              <Button
                type="submit"
                size="sm"
                variant="outline"
                className="w-fit"
                disabled={disabled || !current.callback?.trim()}
              >
                <T>Continue</T>
              </Button>
            </form>
          ) : null}
        </div>
      );
    case "deviceCode":
      return (
        <div className="grid gap-2 text-sm">
          <p className="text-muted-foreground">
            <T>
              Enter{" "}
              <code className="select-all font-mono text-foreground">
                <Var>{interaction.userCode}</Var>
              </code>{" "}
              on the provider's page.
            </T>
          </p>
          <div>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => onOpen(interaction.url)}
            >
              <T>Open sign-in page</T>
            </Button>
          </div>
        </div>
      );
    case "code":
      return (
        <form
          className="grid gap-2 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            const value = current.code?.trim();
            if (value) onRespond({ type: "code", value });
          }}
        >
          <label className="grid gap-1">
            {interaction.label}
            <Input
              size="sm"
              autoComplete="one-time-code"
              maxLength={4_096}
              placeholder={interaction.format}
              value={current.code ?? ""}
              disabled={disabled}
              onChange={(event) => update("code", event.target.value)}
            />
          </label>
          <div className="flex flex-wrap gap-1.5">
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={disabled || !current.code?.trim()}
            >
              <T>Send code</T>
            </Button>
            {interaction.url ? (
              <Button
                type="button"
                size="sm"
                variant="ghost-muted"
                disabled={disabled}
                onClick={() => onOpen(interaction.url!)}
              >
                <T>Open sign-in page</T>
              </Button>
            ) : null}
          </div>
        </form>
      );
    case "credentials":
      return (
        <form
          className="grid gap-2 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            onRespond({ type: "credentials", values: current });
          }}
        >
          {interaction.fields.map((field) => (
            <label key={field.name} className="grid gap-1">
              {field.label}
              <Input
                size="sm"
                type={field.secret ? "password" : "text"}
                autoComplete="off"
                maxLength={16_384}
                value={current[field.name] ?? ""}
                disabled={disabled}
                onChange={(event) => update(field.name, event.target.value)}
              />
            </label>
          ))}
          <Button type="submit" size="sm" variant="outline" className="w-fit" disabled={disabled}>
            <T>Connect</T>
          </Button>
        </form>
      );
    case "terminal":
      return (
        <p className="text-sm text-muted-foreground">
          {gt`This sign-in has a step this app cannot show. Cancel it and choose another sign-in method.`}
        </p>
      );
  }
}
