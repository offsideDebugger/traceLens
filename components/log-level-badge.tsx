import type { LogLevel } from "@/lib/log-parser";

const LEVEL_STYLES: Record<LogLevel, string> = {
  TRACE: "border-border bg-muted text-muted-foreground",
  DEBUG: "border-border bg-muted text-muted-foreground",
  INFO: "border-info-border bg-info-bg text-info-fg",
  WARN: "border-warning-border bg-warning-bg text-warning-fg",
  ERROR: "border-danger-border bg-danger-bg text-danger-fg",
  FATAL:
    "border-danger-strong-border bg-danger-strong-bg text-danger-strong-fg",
};

export function LogLevelBadge({ level }: { level: LogLevel }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium tracking-wide ${
        LEVEL_STYLES[level] ?? LEVEL_STYLES.INFO
      }`}
    >
      {level}
    </span>
  );
}
