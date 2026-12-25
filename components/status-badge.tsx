import type { InvestigationDto } from "@/lib/investigation-dto";

const STATUS_STYLES: Record<InvestigationDto["status"], string> = {
  PENDING: "bg-zinc-100 text-zinc-700 border-zinc-200",
  PROCESSING: "bg-amber-50 text-amber-700 border-amber-200",
  COMPLETED: "bg-emerald-50 text-emerald-700 border-emerald-200",
  FAILED: "bg-red-50 text-red-700 border-red-200",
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
