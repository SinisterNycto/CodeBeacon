import Link from "next/link";
import type { Repo } from "@/types";

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export default function RepoList({ repos }: { repos: Repo[] }) {
  return (
    <section className="panel overflow-hidden">
      <h2 className="px-5 pb-2 pt-5 text-[16px] font-medium">Repositories</h2>
      {repos.length === 0 ? (
        <p className="px-5 pb-5 text-[14px] leading-[1.5] text-[var(--muted)]">
          One appears after CodeBeacon gets a pull request in a repository you can read.
        </p>
      ) : (
        <ul className="divide-y divide-[var(--line)]">
          {repos.map((repo) => (
            <li key={repo.repoName}>
              <Link href={`/dashboard/repo?name=${encodeURIComponent(repo.repoName)}`} className="row-link block px-5 py-3">
                <p className="break-words font-mono text-[14px]">{repo.repoName}</p>
                <p className="mt-1 text-[13px] text-[var(--muted)]">
                  {count(repo.pullRequests, "pull request")}, {count(repo.reviews, "review")}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
