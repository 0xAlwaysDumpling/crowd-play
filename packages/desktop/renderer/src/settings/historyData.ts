// The "History and data" settings from app.js's Settings view, kept in Settings > About.

/** app.js's "Delete history after" choices (days; 0 is Never). */
export const HISTORY_DAYS_OPTIONS: { value: string; label: string }[] = [
  { value: "0", label: "Never" },
  { value: "1", label: "1 day" },
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
];

/** The "Stored on this Mac" line, worded as app.js's loadUsage. */
export function formatUsage(u: { readonly count: number; readonly bytes: number }): string {
  if (!u.count) return "Nothing saved yet";
  const mb = u.bytes / 1_048_576;
  const size = mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(u.bytes / 1024))} KB`;
  return `${u.count} action${u.count === 1 ? "" : "s"}, ${size}`;
}
