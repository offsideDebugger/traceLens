"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { StatusBadge } from "@/components/status-badge";
import { getApiErrorMessage } from "@/lib/client-errors";
import type { InvestigationDto } from "@/lib/investigation-dto";

export default function HomePage() {
  const router = useRouter();
  const [investigations, setInvestigations] = useState<
    InvestigationDto[] | null
  >(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const loadInvestigations = useCallback(async (silent = false) => {
    try {
      const response = await fetch("/api/investigations", {
        cache: "no-store",
      });
      const payload = await response.json().catch(() => null);

      if (!response.ok) {
        if (response.status === 401) {
          router.replace("/login");
          return;
        }
        if (silent) {
          return;
        }
        setLoadError(
          getApiErrorMessage(payload, "Could not load investigations.")
        );
        setInvestigations([]);
        return;
      }

      const data = payload as { investigations?: InvestigationDto[] };
      setLoadError(null);
      setInvestigations(data.investigations ?? []);
    } catch {
      if (silent) {
        return;
      }
      setLoadError("Could not load investigations. Check your connection.");
      setInvestigations([]);
    }
  }, [router]);

  useEffect(() => {
    void Promise.resolve().then(() => loadInvestigations());
  }, [loadInvestigations]);

  const hasProcessing =
    investigations?.some(
      (investigation) => investigation.status === "PROCESSING"
    ) ?? false;

  useEffect(() => {
    if (!hasProcessing) {
      return;
    }
    const interval = window.setInterval(() => {
      void loadInvestigations(true);
    }, 3000);
    return () => window.clearInterval(interval);
  }, [hasProcessing, loadInvestigations]);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (creating) {
      return;
    }

    const trimmedName = name.trim();

    if (!trimmedName) {
      setCreateError("Please enter an investigation name.");
      return;
    }

    setCreating(true);
    setCreateError(null);

    try {
      const response = await fetch("/api/investigations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmedName }),
      });
      const payload = await response.json().catch(() => null);

      if (!response.ok) {
        setCreateError(
          getApiErrorMessage(payload, "Could not create the investigation.")
        );
        return;
      }

      const created = payload as InvestigationDto;
      router.push(`/investigations/${created.id}`);
    } catch {
      setCreateError("Could not create the investigation. Please try again.");
    } finally {
      setCreating(false);
    }
  }

  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-6 py-12">
      <header className="mb-10">
        <p className="mb-2 text-xs font-semibold uppercase tracking-[0.2em] text-muted-foreground">
          TraceLens
        </p>
        <h1 className="text-3xl font-semibold tracking-tight text-foreground">
          Log investigations
        </h1>
        <p className="mt-2 max-w-xl text-sm text-muted-foreground">
          Create an investigation, upload a JSONL log file, and follow
          asynchronous processing through to completion.
        </p>
      </header>

      <section className="mb-10 rounded-xl border border-border bg-card p-5 shadow-xs">
        <h2 className="text-sm font-semibold text-foreground">
          New investigation
        </h2>
        <form
          onSubmit={handleCreate}
          className="mt-3 flex flex-col gap-3 sm:flex-row"
        >
          <label htmlFor="investigation-name" className="sr-only">
            Investigation name
          </label>
          <input
            id="investigation-name"
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={255}
            placeholder="e.g. Checkout 500s after deploy"
            disabled={creating}
            className="h-10 flex-1 rounded-lg border border-border-strong bg-card px-3 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:border-ring focus:ring-2 focus:ring-ring/30 disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={creating}
            className="inline-flex h-10 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-60"
          >
            {creating ? "Creating..." : "Create investigation"}
          </button>
        </form>
        {createError ? (
          <p className="mt-3 text-sm text-danger-fg" role="alert">
            {createError}
          </p>
        ) : null}
      </section>

      <section>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-foreground">
            Your investigations
          </h2>
          <button
            type="button"
            onClick={() => void loadInvestigations()}
            className="rounded-md px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            Refresh
          </button>
        </div>

        {investigations === null ? (
          <div className="rounded-xl border border-dashed border-border-strong bg-card p-8 text-center text-sm text-muted-foreground">
            Loading investigations...
          </div>
        ) : loadError ? (
          <div
            className="rounded-xl border border-danger-border bg-danger-bg p-5 text-sm text-danger-fg"
            role="alert"
          >
            <p>{loadError}</p>
            <button
              type="button"
              onClick={() => void loadInvestigations()}
              className="mt-3 rounded-md border border-danger-border bg-card px-3 py-1.5 text-xs font-medium text-danger-fg hover:bg-danger-strong-bg"
            >
              Try again
            </button>
          </div>
        ) : investigations.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border-strong bg-card p-8 text-center">
            <p className="text-sm font-medium text-foreground">
              No investigations yet
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              Create one above to start uploading logs.
            </p>
          </div>
        ) : (
          <ul className="space-y-3">
            {investigations.map((investigation) => (
              <li key={investigation.id}>
                <Link
                  href={`/investigations/${investigation.id}`}
                  className="block rounded-xl border border-border bg-card p-4 shadow-xs transition-colors hover:border-border-strong hover:bg-surface-subtle"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">
                        {investigation.name}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        Created{" "}
                        {new Date(investigation.createdAt).toLocaleString()}
                        {investigation.filename
                          ? ` · ${investigation.filename}`
                          : " · No file uploaded"}
                      </p>
                      {investigation.status === "FAILED" ? (
                        <p className="mt-1 break-words text-xs text-danger-fg">
                          Processing failed:{" "}
                          {investigation.errorMessage ??
                            "the upload could not be processed."}
                        </p>
                      ) : null}
                      {investigation.status === "COMPLETED" &&
                      investigation.latestUpload?.status === "FAILED" ? (
                        <p className="mt-1 break-words text-xs text-warning-fg">
                          Latest replacement upload failed
                          {investigation.latestUpload.errorMessage
                            ? `: ${investigation.latestUpload.errorMessage}`
                            : "."}{" "}
                          Previous events remain available.
                        </p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      <span className="text-xs text-muted-foreground">
                        {investigation.totalEvents.toLocaleString()}{" "}
                        {investigation.totalEvents === 1 ? "event" : "events"}
                      </span>
                      <StatusBadge status={investigation.status} />
                    </div>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
