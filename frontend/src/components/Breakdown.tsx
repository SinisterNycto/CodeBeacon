export type Part = { label: string; count: number; color: string };

/** Parts of a whole as one bar, with every count written out beside its label. */
export default function Breakdown({ parts }: { parts: Part[] }) {
  return (
    <>
      <div className="flex h-2 gap-[2px]" aria-hidden="true">
        {parts.filter((part) => part.count > 0).map((part) => (
          <div key={part.label} className="rounded-[4px]" style={{ flexGrow: part.count, background: part.color }} title={`${part.label}: ${part.count}`} />
        ))}
      </div>
      <dl className="mt-3 grid gap-2 text-[14px]">
        {parts.map((part) => (
          <div key={part.label} className="flex items-center gap-2">
            <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: part.color }} />
            <dt className="flex-1">{part.label}</dt>
            <dd className="font-mono">{part.count}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}
