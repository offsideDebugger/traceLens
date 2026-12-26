"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type SyntheticEvent,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { InvestigationAnalysis } from "@/components/investigation-analysis";
import { InvestigationInvestigator } from "@/components/investigation-investigator";
import { LogExplorer } from "@/components/log-explorer";
import { StatusBadge } from "@/components/status-badge";
import { getApiErrorMessage } from "@/lib/client-errors";
import type {
  InvestigationDto,
  InvestigationStatusDto,
} from "@/lib/investigation-dto";

const POLL_INTERVAL_MS = 1500;
const FALLBACK_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ALLOWED_UPLOAD_EXTENSIONS = [".jsonl", ".ndjson"];

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    const megabytes = bytes / (1024 * 1024);
    return `${Number.isInteger(megabytes) ? megabytes : megabytes.toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    const kilobytes = bytes / 1024;
    return `${Number.isInteger(kilobytes) ? kilobytes : kilobytes.toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

function validateSelectedFile(file: File, maxBytes: number): string | null {
  const lowerName = file.name.toLowerCase();
  const hasAllowedExtension = ALLOWED_UPLOAD_EXTENSIONS.some((extension) =>
    lowerName.endsWith(extension)
  );
  if (!hasAllowedExtension) {
    return "Only JSONL files (.jsonl or .ndjson) are accepted.";
  }
  if (file.size === 0) {
    return "The selected file is empty.";
  }
  if (file.size > maxBytes) {
    return `File is too large (${formatFileSize(file.size)}). Maximum size is ${formatFileSize(maxBytes)}.`;
  }
  return null;
}

export function InvestigationDetail({
  investigationId,
}: {
  investigationId: string;
}) {
  const router = useRouter();
  const [investigation, setInvestigation] =
    useState<InvestigationDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadInvestigation = useCallback(async () => {
    try {
      const response = await fetch(`/api/investigations/${investigationId}`, {
        cache: "no-store",
      });

      if (response.status === 404) {
        setNotFound(true);
        setLoadError(null);
        setInvestigation(null);
        return;
      }

      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        setLoadError(
          getApiErrorMessage(payload, "Could not load this investigation.")
        );
        return;
      }

      setNotFound(false);
      setLoadError(null);
      setInvestigation(payload as InvestigationDto);
    } catch {
      setLoadError(
        "Could not load this investigation. Check your connection and try again."
      );
    } finally {
      setLoading(false);
    }
  }, [investigationId]);

  function retryLoad() {
    setLoading(true);
    setLoadError(null);
    setNotFound(false);
    void loadInvestigation();
  }

  useEffect(() => {
    void Promise.resolve().then(loadInvestigation);
  }, [loadInvestigation]);

  const currentStatus = investigation?.status;

  useEffect(() => {
    if (currentStatus !== "PROCESSING") {
      return;
    }

    let cancelled = false;

    const pollStatus = async () => {
      try {
        const response = await fetch(
          `/api/investigations/${investigationId}/status`,
          { cache: "no-store" }
        );

        if (!response.ok) {
          return;
        }

        const status = (await response.json()) as InvestigationStatusDto;
        if (cancelled) {
          return;
        }

        setInvestigation((previous) =>
          previous
            ? {
                ...previous,
                status: status.status,
                totalEvents: status.totalEvents,
                filename: status.filename,
                malformedLines: status.malformedLines,
                errorMessage: status.errorMessage,
                maxUploadBytes: status.maxUploadBytes,
                latestUpload: status.latestUpload,
              }
            : previous
        );
        if (status.status !== "PROCESSING") {
          setUploadNotice(null);
        }
      } catch {
        // Transient polling failures are retried on the next tick.
      }
    };

    void pollStatus();
    const interval = window.setInterval(() => {
      void pollStatus();
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [currentStatus, investigationId]);

  function clearSelectedFile() {
    setSelectedFile(null);
    setUploadError(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    setUploadError(null);
    setUploadNotice(null);

    if (!file) {
      setSelectedFile(null);
      return;
    }

    const validationError = validateSelectedFile(
      file,
      investigation?.maxUploadBytes ?? FALLBACK_MAX_UPLOAD_BYTES
    );
    if (validationError) {
      setSelectedFile(null);
      setUploadError(validationError);
      event.target.value = "";
      return;
    }

    setSelectedFile(file);
  }

  async function handleUpload(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();

    if (uploading || investigation?.status === "PROCESSING") {
      return;
    }

    if (!selectedFile) {
      setUploadError("Choose a .jsonl or .ndjson file to upload.");
      return;
    }

    const validationError = validateSelectedFile(
      selectedFile,
      investigation?.maxUploadBytes ?? FALLBACK_MAX_UPLOAD_BYTES
    );
    if (validationError) {
      setUploadError(validationError);
      return;
    }

    setUploading(true);
    setUploadError(null);
    setUploadNotice(null);

    try {
      const formData = new FormData();
      formData.append("file", selectedFile);

      const response = await fetch(
        `/api/investigations/${investigationId}/upload`,
        {
          method: "POST",
          body: formData,
        }
      );

      const payload = await response.json().catch(() => null);

      if (!response.ok) {
        setUploadError(
          getApiErrorMessage(payload, "Upload failed. Please try again.")
        );
        if (response.status === 409) {
          void loadInvestigation();
        }
        return;
      }

      const data = payload as { investigation?: InvestigationDto };
      if (data.investigation) {
        setInvestigation(data.investigation);
      }

      setSelectedFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      setUploadNotice(
        "Upload accepted. Background processing has started; this page will update automatically."
      );
    } catch {
      setUploadError("Upload failed. Check your connection and try again.");
    } finally {
      setUploading(false);
    }
  }

  async function handleDelete() {
    if (!investigation || deleting) {
      return;
    }

    const confirmed = window.confirm(
      `Delete "${investigation.name}" and all of its events?`
    );
    if (!confirmed) {
      return;
    }

    setDeleting(true);
    setDeleteError(null);

    try {
      const response = await fetch(
        `/api/investigations/${investigationId}`,
        { method: "DELETE" }
      );

      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        setDeleteError(
          getApiErrorMessage(payload, "Could not delete the investigation.")
        );
        return;
      }

      router.push("/");
      router.refresh();
    } catch {
      setDeleteError("Could not delete the investigation. Please try again.");
    } finally {
      setDeleting(false);
    }
  }

  if (loading) {
    return (
      <main className="mx-auto w-full max-w-4xl flex-1 px-6 py-12">
        <p className="text-sm text-zinc-500">Loading investigation...</p>
      </main>
    );
  }

  if (notFound) {
    return (
      <main className="mx-auto w-full max-w-4xl flex-1 px-6 py-12">
        <div className="rounded-xl border border-zinc-200 bg-white p-8 text-center">
          <h1 className="text-lg font-semibold text-zinc-900">
            Investigation not found
          </h1>
          <p className="mt-2 text-sm text-zinc-500">
            It may not exist or may belong to another workspace.
          </p>
          <Link
            href="/"
            className="mt-4 inline-flex rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700"
          >
            Back to investigations
          </Link>
        </div>
      </main>
    );
  }

  if (loadError || !investigation) {
    return (
      <main className="mx-auto w-full max-w-4xl flex-1 px-6 py-12">
        <div className="mb-6">
          <Link
            href="/"
            className="text-sm font-medium text-zinc-500 hover:text-zinc-900"
          >
            ← All investigations
          </Link>
        </div>
        <div className="rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-700">
          <p>{loadError ?? "Could not load this investigation."}</p>
          <button
            type="button"
            onClick={retryLoad}
            className="mt-3 rounded-md border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100"
          >
            Try again
          </button>
        </div>
      </main>
    );
  }

  const isProcessing = investigation.status === "PROCESSING";

  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-6 py-12">
      <div className="mb-6">
        <Link
          href="/"
          className="text-sm font-medium text-zinc-500 hover:text-zinc-900"
        >
          ← All investigations
        </Link>
      </div>

      <header className="mb-8 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="break-words text-2xl font-semibold tracking-tight text-zinc-950">
            {investigation.name}
          </h1>
          <p className="mt-1 text-xs text-zinc-500">
            Created {new Date(investigation.createdAt).toLocaleString()}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <StatusBadge status={investigation.status} />
          <button
            type="button"
            onClick={() => void handleDelete()}
            disabled={deleting || isProcessing}
            title={
              isProcessing
                ? "Wait for processing to finish before deleting"
                : "Delete investigation"
            }
            className="rounded-md border border-zinc-200 bg-white px-2.5 py-1 text-xs font-medium text-red-600 transition-colors hover:border-red-200 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {deleting ? "Deleting..." : "Delete"}
          </button>
        </div>
      </header>

      {deleteError ? (
        <p
          className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
          role="alert"
        >
          {deleteError}
        </p>
      ) : null}

      <section className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-zinc-200 bg-white p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            File
          </p>
          <p className="mt-1 truncate text-sm font-medium text-zinc-900">
            {investigation.filename ?? "No file uploaded"}
          </p>
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            Total events
          </p>
          <p className="mt-1 text-sm font-medium text-zinc-900">
            {investigation.totalEvents.toLocaleString()}
          </p>
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            Malformed lines skipped
          </p>
          <p className="mt-1 text-sm font-medium text-zinc-900">
            {investigation.malformedLines.toLocaleString()}
          </p>
        </div>
      </section>

      <section
        className={`mb-6 rounded-xl border p-4 text-sm ${
          investigation.status === "COMPLETED"
            ? "border-emerald-200 bg-emerald-50 text-emerald-800"
            : investigation.status === "FAILED"
              ? "border-red-200 bg-red-50 text-red-800"
              : investigation.status === "PROCESSING"
                ? "border-amber-200 bg-amber-50 text-amber-800"
                : "border-zinc-200 bg-white text-zinc-700"
        }`}
        aria-live="polite"
      >
        {investigation.status === "PENDING" ? (
          <p>Upload a JSONL log file below to start processing.</p>
        ) : null}

        {investigation.status === "PROCESSING" ? (
          <div>
            <p className="font-medium">
              {investigation.latestUpload?.status === "PENDING"
                ? "Upload queued for processing..."
                : "Processing uploaded log file..."}
            </p>
            <p className="mt-1 text-xs opacity-80">
              {investigation.latestUpload?.filename
                ? `${investigation.latestUpload.filename}: `
                : ""}
              The worker is parsing and storing events. This page checks for
              updates automatically.
            </p>
            {uploadNotice ? (
              <p className="mt-2 text-xs font-medium">{uploadNotice}</p>
            ) : null}
          </div>
        ) : null}

        {investigation.status === "COMPLETED" ? (
          <div>
            <p className="font-medium">Processing completed</p>
            <p className="mt-1">
              {investigation.totalEvents.toLocaleString()} event
              {investigation.totalEvents === 1 ? "" : "s"} processed.
              {investigation.malformedLines > 0
                ? ` ${investigation.malformedLines.toLocaleString()} malformed line${
                    investigation.malformedLines === 1 ? " was" : "s were"
                  } skipped.`
                : ""}
            </p>
          </div>
        ) : null}

        {investigation.status === "FAILED" ? (
          <div>
            <p className="font-medium">Processing failed</p>
            <p className="mt-1">
              {investigation.errorMessage ??
                "An unknown error occurred while processing the file."}
            </p>
            <p className="mt-1 text-xs opacity-80">
              Fix the file and upload it again to retry processing.
            </p>
          </div>
        ) : null}
      </section>

      {investigation.status === "COMPLETED" &&
      investigation.latestUpload?.status === "FAILED" ? (
        <section className="mb-6 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <p className="font-medium">Latest replacement upload failed</p>
          <p className="mt-1">
            {investigation.latestUpload.errorMessage ??
              "An unknown error occurred while processing the replacement file."}{" "}
            The previously processed events are still available.
          </p>
        </section>
      ) : null}

      {investigation.status === "COMPLETED" ? (
        <InvestigationAnalysis
          investigationId={investigationId}
          refreshKey={`${investigation.latestUpload?.status ?? ""}:${investigation.latestUpload?.id ?? ""}:${investigation.totalEvents}`}
        />
      ) : null}

      {investigation.status === "COMPLETED" ? (
        <LogExplorer
          investigationId={investigationId}
          refreshKey={`${investigation.latestUpload?.status ?? ""}:${investigation.latestUpload?.id ?? ""}:${investigation.totalEvents}`}
        />
      ) : null}

      {investigation.status === "COMPLETED" ? (
        <InvestigationInvestigator
          key={`${investigation.latestUpload?.status ?? ""}:${investigation.latestUpload?.id ?? ""}:${investigation.totalEvents}`}
          investigationId={investigationId}
        />
      ) : null}

      <section className="rounded-xl border border-zinc-200 bg-white p-5 shadow-xs">
        <h2 className="text-sm font-semibold text-zinc-900">
          Upload log file
        </h2>
        <p className="mt-1 text-xs text-zinc-500">
          Accepted formats: JSONL (.jsonl or .ndjson). One JSON log event per
          line. Maximum size: {formatFileSize(investigation.maxUploadBytes)}.
        </p>

        <form onSubmit={handleUpload} className="mt-4 space-y-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <input
              ref={fileInputRef}
              type="file"
              accept=".jsonl,.ndjson,application/x-ndjson,application/jsonl,application/json,text/plain"
              onChange={handleFileChange}
              disabled={isProcessing || uploading}
              className="block w-full flex-1 text-sm text-zinc-700 file:mr-3 file:rounded-md file:border-0 file:bg-zinc-100 file:px-3 file:py-2 file:text-sm file:font-medium file:text-zinc-700 hover:file:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={isProcessing || uploading || !selectedFile}
              className="inline-flex h-10 shrink-0 items-center justify-center rounded-lg bg-zinc-900 px-4 text-sm font-medium text-white transition-colors hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isProcessing
                ? "Processing..."
                : uploading
                  ? "Uploading..."
                  : "Upload & process"}
            </button>
          </div>
          {selectedFile ? (
            <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-600">
              <span className="break-all">
                Selected:{" "}
                <span className="font-medium text-zinc-800">
                  {selectedFile.name}
                </span>{" "}
                ({formatFileSize(selectedFile.size)})
              </span>
              <button
                type="button"
                onClick={clearSelectedFile}
                disabled={uploading || isProcessing}
                className="font-medium text-zinc-500 underline-offset-2 hover:text-zinc-900 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
              >
                Remove
              </button>
            </div>
          ) : null}
          {uploadError ? (
            <p className="text-sm text-red-600" role="alert">
              {uploadError}
            </p>
          ) : null}
        </form>

        {investigation.filename &&
        (investigation.status === "COMPLETED" ||
          investigation.status === "FAILED") ? (
          <p className="mt-3 text-xs text-zinc-500">
            Uploading another file replaces the current events only if the new
            upload finishes successfully. Uploading and background processing
            are separate steps: you can watch progress above after the upload
            is accepted.
          </p>
        ) : null}
      </section>
    </main>
  );
}
