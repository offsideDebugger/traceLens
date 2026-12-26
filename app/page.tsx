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
  }, []);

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
        <p className="mb-2 text-xs font-semibold uppercase tracking-[0.2em] text-zinc-500">
          TraceLens
        </p>
        <h1 className="text-3xl font-semibold tracking-tight text-zinc-950">
          Log investigations
        </h1>
        <p className="mt-2 max-w-xl text-sm text-zinc-600">
          Create an investigation, upload a JSONL log file, and follow
          asynchronous processing through to completion.
        </p>
      </header>

      <section className="mb-10 rounded-xl border border-zinc-200 bg-white p-5 shadow-xs">
        <h2 className="text-sm font-semibold text-zinc-900">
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
            className="h-10 flex-1 rounded-lg border border-zinc-300 bg-white px-3 text-sm text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-zinc-500 focus:ring-2 focus:ring-zinc-200 disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={creating}
            className="inline-flex h-10 items-center justify-center rounded-lg bg-zinc-900 px-4 text-sm font-medium text-white transition-colors hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {creating ? "Creating..." : "Create investigation"}
          </button>
        </form>
        {createError ? (
          <p className="mt-3 text-sm text-red-600" role="alert">
            {createError}
          </p>
        ) : null}
      </section>

      <section>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-zinc-900">
            Your investigations
          </h2>
          <button
            type="button"
            onClick={() => void loadInvestigations()}
            className="rounded-md px-2.5 py-1.5 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900"
          >
            Refresh
          </button>
        </div>

        {investigations === null ? (
          <div className="rounded-xl border border-dashed border-zinc-300 bg-white p-8 text-center text-sm text-zinc-500">
            Loading investigations...
          </div>
        ) : loadError ? (
          <div
            className="rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-700"
            role="alert"
          >
            <p>{loadError}</p>
            <button
              type="button"
              onClick={() => void loadInvestigations()}
              className="mt-3 rounded-md border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100"
            >
              Try again
            </button>
          </div>
        ) : investigations.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-300 bg-white p-8 text-center">
            <p className="text-sm font-medium text-zinc-700">
              No investigations yet
            </p>
            <p className="mt-1 text-sm text-zinc-500">
              Create one above to start uploading logs.
            </p>
          </div>
        ) : (
          <ul className="space-y-3">
            {investigations.map((investigation) => (
              <li key={investigation.id}>
                <Link
                  href={`/investigations/${investigation.id}`}
                  className="block rounded-xl border border-zinc-200 bg-white p-4 shadow-xs transition-colors hover:border-zinc-300 hover:bg-zinc-50"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-zinc-900">
                        {investigation.name}
                      </p>
                      <p className="mt-1 text-xs text-zinc-500">
                        Created{" "}
                        {new Date(investigation.createdAt).toLocaleString()}
                        {investigation.filename
                          ? ` · ${investigation.filename}`
                          : " · No file uploaded"}
                      </p>
                      {investigation.status === "FAILED" ? (
                        <p className="mt-1 break-words text-xs text-red-600">
                          Processing failed:{" "}
                          {investigation.errorMessage ??
                            "the upload could not be processed."}
                        </p>
                      ) : null}
                      {investigation.status === "COMPLETED" &&
                      investigation.latestUpload?.status === "FAILED" ? (
                        <p className="mt-1 break-words text-xs text-amber-700">
                          Latest replacement upload failed
                          {investigation.latestUpload.errorMessage
                            ? `: ${investigation.latestUpload.errorMessage}`
                            : "."}{" "}
                          Previous events remain available.
                        </p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      <span className="text-xs text-zinc-500">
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
