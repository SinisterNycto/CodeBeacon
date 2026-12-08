"use client";

import { useApi } from "@/lib/useApi";
import type { RepoConfig as RepoConfigData } from "@/types";

const EXAMPLE = `ignore:
  - "docs/**"
rules:
  - "validate all user input"
severity_threshold: warning
inline_comments: true`;

export default function RepoConfig({ repo }: { repo: string }) {
  const { data, loading } = useApi<RepoConfigData>(`/api/config?repo=${encodeURIComponent(repo)}`);

  return (
    <section className="panel p-5">
      <h2 className="text-[16px] font-medium">Review settings</h2>
      {loading && <p className="mt-3 text-[16px] text-[var(--muted)]">Reading the config.</p>}
      {!loading && !data && <p className="mt-3 text-[16px]">GitHub did not return the config. Refresh the page.</p>}
      {data && <Settings repo={repo} data={data} />}
    </section>
  );
}

function Settings({ repo, data }: { repo: string; data: RepoConfigData }) {
  const { config, found, path, warnings } = data;
  const lists = [
    { label: "Ignored paths", items: config.ignore, none: "Only lockfiles, generated and vendored files are skipped." },
    { label: "Extra review rules", items: config.rules, none: "None." },
  ];

  return (
    <>
      <p className="mt-2 max-w-[62ch] text-[14px] leading-[1.5] text-[var(--muted)]">
        {found
          ? `From ${path} on the default branch. A review reads the file from the pull request's base commit.`
          : `No ${path} on the default branch, or CodeBeacon cannot read it. These are the defaults.`}
      </p>
      <dl className="mt-4 grid gap-4">
        <div>
          <dt className="text-[14px] text-[var(--muted)]">Lowest severity reported</dt>
          <dd className="mt-1 text-[16px]">{config.severityThreshold}</dd>
        </div>
        <div>
          <dt className="text-[14px] text-[var(--muted)]">Inline comments</dt>
          <dd className="mt-1 text-[16px]">{config.inlineComments ? "On" : "Off, findings appear in the check run only"}</dd>
        </div>
        {lists.map((list) => (
          <div key={list.label}>
            <dt className="text-[14px] text-[var(--muted)]">{list.label}</dt>
            <dd className="mt-1 text-[16px]">
              {list.items.length === 0 ? list.none : (
                <ul className="grid gap-1">
                  {list.items.map((item, index) => (
                    <li key={index} className="break-words font-mono text-[13px]">{item}</li>
                  ))}
                </ul>
              )}
            </dd>
          </div>
        ))}
      </dl>
      {warnings.length > 0 && (
        <div className="mt-4">
          <p className="text-[14px] text-[var(--critical)]">Problems in the file</p>
          <ul className="mt-1 grid gap-1 text-[14px]">
            {warnings.map((warning) => <li key={warning}>{warning}</li>)}
          </ul>
        </div>
      )}
      {!found && (
        <div className="mt-4">
          <p className="text-[14px] leading-[1.5]">
            To change them, create a file named <code className="font-mono text-[13px]">{path}</code> in the repository&apos;s
            top folder. Every line is optional.
          </p>
          <pre className="mt-2 whitespace-pre-wrap break-words rounded-[8px] bg-[var(--bg)] p-3 font-mono text-[13px] leading-6">
            {EXAMPLE}
          </pre>
        </div>
      )}
      <a
        className="link mt-4 inline-flex min-h-[44px] items-center text-[14px] underline underline-offset-4"
        href={found ? `https://github.com/${repo}/blob/HEAD/${path}` : `https://github.com/${repo}`}
        target="_blank"
        rel="noopener noreferrer"
      >
        {found ? "Open the file on GitHub" : "Open the repository on GitHub"}
      </a>
    </>
  );
}
