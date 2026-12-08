"use client";

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AXIS, TOOLTIP } from "@/components/SeverityChart";
import { fillDays, formatCost, formatDuration, formatRate } from "@/lib/format";
import { useApi } from "@/lib/useApi";
import type { Insights as InsightsData } from "@/types";

const DAYS = 30;

export default function Insights({ repo }: { repo?: string }) {
  const { data, loading } = useApi<InsightsData>(repo ? `/api/insights?repo=${encodeURIComponent(repo)}` : "/api/insights");

  if (loading) return <p className="text-[16px] text-[var(--muted)]">Loading feedback and cost.</p>;
  if (!data) return <p className="panel p-6 text-[16px]">Feedback and cost did not load. Refresh the page.</p>;

  return (
    <section className="grid gap-6 lg:grid-cols-2">
      <Acceptance feedback={data.feedback} />
      <Cost usage={data.usage} daily={data.daily} />
    </section>
  );
}

function Acceptance({ feedback }: { feedback: InsightsData["feedback"] }) {
  const parts = [
    { label: "Accepted", count: feedback.accepted, color: "var(--good)" },
    { label: "Rejected", count: feedback.rejected, color: "var(--critical)" },
    { label: "No signal", count: feedback.noSignal, color: "var(--muted)" },
  ];

  return (
    <div className="panel min-w-0 p-5">
      <h2 className="text-[20px] font-medium">Acceptance</h2>
      {feedback.comments === 0 ? (
        <p className="mt-3 text-[16px] leading-[1.5] text-[var(--muted)]">
          No inline comments have been read back yet. React with 👍 or 👎 on a comment, or resolve its thread.
        </p>
      ) : (
        <>
          <p className="mt-3 font-mono text-[32px] leading-none">{formatRate(feedback.acceptanceRate)}</p>
          <p className="mt-2 text-[14px] text-[var(--muted)]">
            accepted out of {feedback.accepted + feedback.rejected} judged, from {feedback.comments} inline comments
          </p>
          <div className="mt-5 flex h-3 gap-[2px]" aria-hidden="true">
            {parts.filter((part) => part.count > 0).map((part) => (
              <div key={part.label} className="rounded-[4px]" style={{ flexGrow: part.count, background: part.color }} title={`${part.label}: ${part.count}`} />
            ))}
          </div>
          <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[14px]">
            {parts.map((part) => (
              <div key={part.label} className="flex items-center gap-2">
                <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: part.color }} />
                <dt>{part.label}</dt>
                <dd className="font-mono">{part.count}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-4 max-w-[52ch] text-[14px] leading-[1.5] text-[var(--muted)]">
            A resolved thread with no reaction counts as accepted, though it can also mean dismissed. Resolved: {feedback.resolved}.
          </p>
        </>
      )}
    </div>
  );
}

function Cost({ usage, daily }: { usage: InsightsData["usage"]; daily: InsightsData["daily"] }) {
  if (usage.calls === 0) {
    return (
      <div className="panel min-w-0 p-5">
        <h2 className="text-[20px] font-medium">Model cost</h2>
        <p className="mt-3 text-[16px] text-[var(--muted)]">No model calls recorded yet.</p>
      </div>
    );
  }
  const priced = usage.byModel.some((model) => model.costUsd !== null);

  return (
    <div className="panel min-w-0 p-5">
      <h2 className="text-[20px] font-medium">Model cost</h2>
      <p className="mt-3 font-mono text-[32px] leading-none">{formatCost(priced ? usage.costUsd : null)}</p>
      <p className="mt-2 text-[14px] text-[var(--muted)]">
        estimate at list price, {usage.calls} calls, {usage.failedCalls} failed
        {usage.unpricedCalls > 0 && `, ${usage.unpricedCalls} not priced`}
      </p>

      <h3 className="mt-5 text-[14px] text-[var(--muted)]">Per day, last {DAYS} days (UTC)</h3>
      <div className="h-40 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={fillDays(daily, DAYS).map((day) => ({ ...day, day: day.date.slice(5), cost: day.costUsd ?? 0 }))} margin={{ top: 8, right: 0, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="var(--line)" vertical={false} />
            <XAxis dataKey="day" {...AXIS} minTickGap={24} />
            <YAxis {...AXIS} width={64} tickFormatter={(value: number) => (value === 0 ? "$0" : `$${Number(value.toPrecision(2))}`)} />
            <Tooltip {...TOOLTIP} formatter={(value) => [formatCost(Number(value)), "Cost"]} />
            <Bar dataKey="cost" fill="var(--suggestion)" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>

      <div className="mt-4 overflow-x-auto">
        <table className="w-full text-left text-[14px]">
          <thead className="text-[var(--muted)]">
            <tr>
              <th className="py-1 pr-3 font-normal">Model</th>
              <th className="py-1 pr-3 text-right font-normal">Calls</th>
              <th className="py-1 pr-3 text-right font-normal">Average time</th>
              <th className="py-1 text-right font-normal">Cost</th>
            </tr>
          </thead>
          <tbody>
            {usage.byModel.map((model) => (
              <tr key={`${model.provider}/${model.model}`} className="border-t border-[var(--line)]">
                <td className="py-2 pr-3 font-mono text-[13px]">{model.model}</td>
                <td className="py-2 pr-3 text-right font-mono">{model.calls}</td>
                <td className="py-2 pr-3 text-right font-mono">{formatDuration(model.avgLatencyMs)}</td>
                <td className="py-2 text-right font-mono">{formatCost(model.costUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
