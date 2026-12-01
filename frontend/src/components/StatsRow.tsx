import { Stats } from "@/types";

const items = [
  { key: "totalReviews", label: "Reviews" },
  { key: "totalIssues", label: "Findings" },
  { key: "critical", label: "Critical" },
  { key: "warning", label: "Warnings" },
  { key: "suggestion", label: "Suggestions" },
] as const;

export default function StatsRow({ stats }: { stats: Stats | null }) {
  if (!stats) return null;

  return (
    <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-[8px] bg-[var(--line)] md:grid-cols-5">
      {items.map((item) => (
        <div key={item.key} className="bg-[var(--surface)] px-5 py-5">
          <dt className="text-[14px] text-[var(--muted)]">{item.label}</dt>
          <dd className="mt-2 font-mono text-[32px] leading-none">{stats[item.key]}</dd>
        </div>
      ))}
    </dl>
  );
}
