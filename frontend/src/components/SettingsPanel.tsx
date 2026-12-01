"use client";

import { useEffect, useState } from "react";
import { useUser } from "@clerk/nextjs";
import { X } from "lucide-react";

type SaveStatus = "idle" | "success" | "invalid" | "error";

export default function SettingsPanel({ onClose }: { onClose: () => void }) {
  const { user } = useUser();
  const [githubLogin, setGithubLogin] = useState<string | null>(null);
  const [alertEmail, setAlertEmail] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");

  useEffect(() => {
    if (!user?.id) return;
    fetch("/api/me", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        setGithubLogin(data?.githubLogin ?? null);
        setAlertEmail(data?.alertEmail || user.primaryEmailAddress?.emailAddress || "");
      })
      .catch((err) => console.error("Failed to load user preferences", err));
  }, [user?.id, user?.primaryEmailAddress?.emailAddress]);

  const handleSave = async () => {
    setIsSaving(true);
    setSaveStatus("idle");
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ alertEmail: alertEmail.trim() || null }),
      });
      const body = await res.json().catch(() => null);
      if (res.ok) setSaveStatus("success");
      else if (body?.error === "invalid_email") setSaveStatus("invalid");
      else setSaveStatus("error");
    } catch (err) {
      console.error(err);
      setSaveStatus("error");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button type="button" aria-label="Close settings" className="absolute inset-0 bg-black/30" onClick={onClose} />
      <div className="relative w-full max-w-md rounded-[8px] bg-[var(--bg)] p-6" role="dialog" aria-labelledby="settings-title">
        <div className="flex items-start justify-between gap-4">
          <h2 id="settings-title" className="text-[24px] font-medium tracking-[-0.03em]">
            Alert email
          </h2>
          <button type="button" onClick={onClose} className="icon-btn" aria-label="Close settings">
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="mt-3 text-[16px] leading-[1.5]">
          CodeBeacon emails this address when a review of your pull request finds a critical issue. Leave it empty to turn alerts off.
        </p>
        <p className="mt-5 text-[14px] text-[var(--muted)]">GitHub account</p>
        <p className="mt-1 text-[16px]">{githubLogin ? `@${githubLogin}` : "Not connected"}</p>
        <label className="mt-5 block text-[14px] text-[var(--muted)]" htmlFor="alert-email">
          Alert email
        </label>
        <input
          id="alert-email"
          type="email"
          value={alertEmail}
          onChange={(event) => setAlertEmail(event.target.value)}
          className="field mt-2"
        />
        <button type="button" onClick={handleSave} disabled={isSaving || !githubLogin} className="btn btn-primary mt-5 w-full disabled:opacity-50">
          {isSaving ? "Saving" : "Save alert email"}
        </button>
        {saveStatus === "success" && <p className="mt-3 text-[14px]">Alert email saved.</p>}
        {saveStatus === "invalid" && <p className="mt-3 text-[14px]">Write a valid email address, or clear the field.</p>}
        {saveStatus === "error" && <p className="mt-3 text-[14px]">The email was not saved. Try again.</p>}
      </div>
    </div>
  );
}
