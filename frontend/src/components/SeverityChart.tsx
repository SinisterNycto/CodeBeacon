"use client";

import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { Stats } from "@/types";

export const AXIS = { tick: { fill: "var(--muted)", fontSize: 14 }, axisLine: false, tickLine: false } as const;

export const TOOLTIP = {
  cursor: { fill: "var(--line)" },
  contentStyle: { background: "var(--bg)", border: "1px solid var(--line)", borderRadius: 8, color: "var(--ink)" },
  itemStyle: { color: "var(--ink)" },
} as const;

export default function SeverityChart({ stats }: { stats: Stats }) {
  const data = [
    { name: "Critical", count: stats.critical, fill: "var(--critical)" },
    { name: "Warning", count: stats.warning, fill: "var(--warning)" },
    { name: "Suggestion", count: stats.suggestion, fill: "var(--suggestion)" },
  ];

  return (
    <div className="h-56 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 12, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid stroke="var(--line)" vertical={false} />
          <XAxis dataKey="name" {...AXIS} />
          <YAxis {...AXIS} allowDecimals={false} width={32} />
          <Tooltip {...TOOLTIP} />
          <Bar dataKey="count" name="Findings" maxBarSize={48} radius={[4, 4, 0, 0]}>
            {data.map((entry) => (
              <Cell key={entry.name} fill={entry.fill} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
