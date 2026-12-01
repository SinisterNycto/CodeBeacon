"use client";

import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useTheme } from "next-themes";
import { Review } from "@/types";

export default function SeverityChart({ reviews }: { reviews: Review[] }) {
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  const ink = isDark ? "#8e8f92" : "#5d6470";
  const grid = isDark ? "rgba(238,240,243,0.12)" : "rgba(11,12,14,0.12)";

  const counts = { critical: 0, warning: 0, suggestion: 0 };
  reviews.forEach((review) => {
    review.issues?.forEach((issue) => {
      const severity = issue.severity?.toLowerCase() as keyof typeof counts;
      if (counts[severity] !== undefined) counts[severity] += 1;
    });
  });

  const data = [
    { name: "Critical", count: counts.critical, fill: "#b42318" },
    { name: "Warning", count: counts.warning, fill: "#b45309" },
    { name: "Suggestion", count: counts.suggestion, fill: "#1f2de6" },
  ];

  return (
    <div className="h-64 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 12, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid stroke={grid} vertical={false} />
          <XAxis dataKey="name" stroke={ink} tick={{ fill: ink, fontSize: 14 }} axisLine={false} tickLine={false} />
          <YAxis stroke={ink} tick={{ fill: ink, fontSize: 14 }} axisLine={false} tickLine={false} allowDecimals={false} width={32} />
          <Tooltip
            cursor={{ fill: isDark ? "#17181a" : "#eef0f3" }}
            contentStyle={{
              background: isDark ? "#17181a" : "#ffffff",
              border: `1px solid ${grid}`,
              borderRadius: 8,
              color: isDark ? "#eef0f3" : "#0b0c0e",
            }}
          />
          <Bar dataKey="count" maxBarSize={48} radius={[4, 4, 0, 0]}>
            {data.map((entry) => (
              <Cell key={entry.name} fill={entry.fill} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
