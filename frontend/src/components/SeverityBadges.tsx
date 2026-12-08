import type { Severity } from "@/types";

const SEVERITIES: Severity[] = ["critical", "warning", "suggestion"];

/** "2 critical, 1 warning" with a colour dot beside each, or "No findings". */
export default function SeverityBadges({ issues }: { issues: Array<{ severity: Severity }> }) {
  if (issues.length === 0) return <span className="text-[14px] text-[var(--muted)]">No findings</span>;

  return (
    <span className="flex flex-wrap gap-x-4 gap-y-1 text-[14px]">
      {SEVERITIES.map((severity) => {
        const count = issues.filter((issue) => issue.severity === severity).length;
        if (count === 0) return null;
        return (
          <span key={severity} className="flex items-center gap-2 whitespace-nowrap">
            <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: `var(--${severity})` }} />
            {count} {severity}
          </span>
        );
      })}
    </span>
  );
}
