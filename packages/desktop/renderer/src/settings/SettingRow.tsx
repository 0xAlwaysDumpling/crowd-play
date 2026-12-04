// One Settings_Page row: label and description on the left, the control on the right (Req 11.2),
// and the save error for that setting under the description (Req 11.6).
import type { ReactNode } from "react";

export interface SettingRowProps {
  readonly label: ReactNode;
  readonly description?: ReactNode;
  readonly control: ReactNode;
  /** The inline save error for this setting. */
  readonly error?: string | null;
  /** Id on the label, for the control's aria-labelledby. */
  readonly labelId?: string;
}

export function SettingRow({ label, description, control, error, labelId }: SettingRowProps) {
  return (
    <div className="settings-row border-t border-border px-4 py-3.5 first:border-t-0">
      <div className="min-w-0">
        <div id={labelId} className="font-medium">
          {label}
        </div>
        {description ? <div className="text-xs text-muted-foreground">{description}</div> : null}
        {error ? (
          <p role="alert" className="m-0 mt-1 text-xs text-error">
            {error}
          </p>
        ) : null}
      </div>
      <div className="flex items-center gap-2">{control}</div>
    </div>
  );
}
