import type { InvestigationDto } from "@/lib/investigation-dto";

const STATUS_STYLES: Record<InvestigationDto["status"], string> = {
  PENDING: "border-border bg-muted text-muted-foreground",
  PROCESSING: "border-warning-border bg-warning-bg text-warning-fg",
  COMPLETED: "border-success-border bg-success-bg text-success-fg",
  FAILED: "border-danger-border bg-danger-bg text-danger-fg",
};

export function StatusBadge({
  status,
}: {
  status: InvestigationDto["status"];
}) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium tracking-wide ${STATUS_STYLES[status]}`}
    >
      {status}
    </span>
  );
}
