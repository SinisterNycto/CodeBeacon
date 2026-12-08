import { Fragment } from "react";
import { parsePatch, placeFindings } from "@/lib/patch";
import type { Issue } from "@/types";

const BACKGROUND = { add: "var(--added)", del: "var(--removed)", context: undefined, hunk: undefined };
const MARK = { add: "+", del: "-", context: " ", hunk: " " };

export function Finding({ issue, showLine = false }: { issue: Issue; showLine?: boolean }) {
  return (
    <div className="border-y border-[var(--line)] bg-[var(--bg)] px-4 py-3 font-sans">
      <p className="flex items-center gap-2 text-[13px] text-[var(--muted)]">
        <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: `var(--${issue.severity})` }} />
        {issue.severity}
        {showLine && issue.line > 0 && <span className="font-mono">line {issue.line}</span>}
      </p>
      <p className="mt-1 max-w-[70ch] break-words text-[15px] leading-[1.5]">{issue.message}</p>
    </div>
  );
}

/** One file's changed hunks that have findings, each finding under its line. */
export default function DiffView({ filename, patch, issues }: { filename: string; patch: string | null; issues: Issue[] }) {
  const { hunks, byLine, unplaced, hiddenHunks } = placeFindings(parsePatch(patch ?? ""), issues);

  return (
    <article className="panel overflow-hidden">
      <h3 className="break-words px-4 py-3 font-mono text-[14px]">{filename}</h3>
      {unplaced.map((issue) => <Finding key={issue.id} issue={issue} showLine />)}
      {hunks.map((hunk, index) => (
        <div key={index} className="border-t border-[var(--line)] font-mono text-[13px] leading-6">
          {hunk.map((line, position) => (
            <Fragment key={position}>
              <div className="flex" style={{ background: BACKGROUND[line.kind] }}>
                <span className="w-12 shrink-0 select-none pr-2 text-right text-[var(--muted)]">{line.newLine ?? ""}</span>
                <span className="w-4 shrink-0 select-none">{MARK[line.kind]}</span>
                <span className={`min-w-0 whitespace-pre-wrap break-all pr-3 ${line.kind === "hunk" ? "text-[var(--muted)]" : ""}`}>
                  {line.text}
                </span>
              </div>
              {line.newLine !== null && byLine.get(line.newLine)?.map((issue) => <Finding key={issue.id} issue={issue} />)}
            </Fragment>
          ))}
        </div>
      ))}
      {hiddenHunks > 0 && hunks.length > 0 && (
        <p className="border-t border-[var(--line)] px-4 py-2 text-[13px] text-[var(--muted)]">
          Changes without findings are not shown.
        </p>
      )}
    </article>
  );
}
