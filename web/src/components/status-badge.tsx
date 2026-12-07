import { STATUS_LABELS, type Status } from "@/lib/api";
import { cn } from "@/lib/utils";

const DOT: Record<Status, string> = {
  idea: "bg-status-idea",
  planned: "bg-status-planned",
  in_progress: "bg-status-in-progress",
  done: "bg-status-done",
  dropped: "bg-status-dropped",
};

/** The status in words with a coloured dot; the colour is never the only cue. */
export function StatusBadge({ status, className }: { status: Status; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-2 rounded-full border px-2 text-xs font-medium whitespace-nowrap",
        status === "dropped" ? "text-muted-foreground" : "text-foreground",
        className,
      )}
    >
      <span aria-hidden="true" className={cn("size-2 rounded-full", DOT[status])} />
      {STATUS_LABELS[status]}
    </span>
  );
}
