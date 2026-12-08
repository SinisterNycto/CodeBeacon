import Link from "next/link";
import { formatDistanceToNow } from "date-fns";
import type { Repo } from "@/types";

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export default function RepoList({ repos }: { repos: Repo[] }) {
  if (repos.length === 0) {
    return (
      <p className="panel p-6 text-[16px] leading-[1.5]">
        No repositories yet. One appears here after CodeBeacon gets a pull request in a repository you can read.
      </p>
    );
  }

  return (
    <ul className="grid gap-3 md:grid-cols-2">
      {repos.map((repo) => (
        <li key={repo.repoName}>
          <Link href={`/dashboard/repo?name=${encodeURIComponent(repo.repoName)}`} className="panel card-link block p-5">
            <p className="break-words font-mono text-[15px]">{repo.repoName}</p>
            <p className="mt-2 text-[14px] text-[var(--muted)]">
              {count(repo.pullRequests, "pull request")} · {count(repo.reviews, "review")}
              {repo.lastActivityAt && ` · active ${formatDistanceToNow(new Date(repo.lastActivityAt), { addSuffix: true })}`}
            </p>
          </Link>
        </li>
      ))}
    </ul>
  );
}
