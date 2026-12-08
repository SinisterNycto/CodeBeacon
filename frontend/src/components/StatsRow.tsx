export default function StatsRow({ items }: { items: Array<{ label: string; value: React.ReactNode }> }) {
  return (
    <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-[8px] bg-[var(--line)] md:grid-cols-4">
      {items.map((item) => (
        <div key={item.label} className="bg-[var(--surface)] px-5 py-4">
          <dt className="text-[14px] text-[var(--muted)]">{item.label}</dt>
          <dd className="mt-2 font-mono text-[28px] leading-none">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
