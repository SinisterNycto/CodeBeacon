"use client";

import { useState } from "react";
import Link from "next/link";
import { RefreshCw } from "lucide-react";

export default function PageHeading({
  title,
  back,
  onRefresh,
  refreshing = false,
  children,
}: {
  title: string;
  back?: { href: string; label: string };
  onRefresh?: () => void;
  refreshing?: boolean;
  children?: React.ReactNode;
}) {
  // A reload can finish in a few milliseconds, so the icon always completes a turn.
  const [spinning, setSpinning] = useState(false);

  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        {back && (
          <Link href={back.href} className="link inline-flex min-h-[44px] items-center text-[14px] text-[var(--muted)]">
            Back to {back.label}
          </Link>
        )}
        <h1 className="break-words text-[32px] font-medium tracking-[-0.04em] md:text-[40px]">{title}</h1>
        {children && <div className="mt-2 max-w-[62ch] text-[16px] leading-[1.5] text-[var(--muted)]">{children}</div>}
      </div>
      {onRefresh && (
        <button
          type="button"
          onClick={() => {
            setSpinning(true);
            onRefresh();
          }}
          aria-busy={refreshing}
          className="btn btn-secondary"
        >
          <RefreshCw
            className={`h-4 w-4 ${spinning ? "animate-spin motion-reduce:animate-none" : ""}`}
            onAnimationIteration={() => {
              if (!refreshing) setSpinning(false);
            }}
          />
          Refresh
        </button>
      )}
    </div>
  );
}
