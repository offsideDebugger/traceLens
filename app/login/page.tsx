"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { getApiErrorMessage } from "@/lib/client-errors";

type AuthMode = "login" | "register";
const AUTH_CHANGE_EVENT = "tracelens-auth-change";

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<AuthMode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) {
      return;
    }
    setPending(true);
    setError(null);
    try {
      const response = await fetch(`/api/auth/${mode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        setError(
          getApiErrorMessage(
            payload,
            mode === "login"
              ? "Could not sign in. Please try again."
              : "Could not create your account. Please try again."
          )
        );
        return;
      }
      window.dispatchEvent(new Event(AUTH_CHANGE_EVENT));
      router.replace("/");
      router.refresh();
    } catch {
      setError("Could not reach TraceLens. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  function changeMode(nextMode: AuthMode) {
    setMode(nextMode);
    setError(null);
  }

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 items-center px-6 py-20">
      <section className="w-full rounded-xl border border-border bg-card p-6 shadow-xs">
        <Link
          href="/"
          className="text-xs font-semibold uppercase tracking-[0.2em] text-muted-foreground hover:text-foreground"
        >
          TraceLens
        </Link>
        <h1 className="mt-4 text-2xl font-semibold tracking-tight text-foreground">
          {mode === "login" ? "Sign in" : "Create an account"}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Your investigations are stored in your private workspace.
        </p>

        <form onSubmit={submit} className="mt-6 space-y-4">
          <div>
            <label
              htmlFor="account-email"
              className="mb-1.5 block text-sm font-medium text-foreground"
            >
              Email
            </label>
            <input
              id="account-email"
              type="email"
              autoComplete="email"
              required
              maxLength={320}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              disabled={pending}
              className="h-10 w-full rounded-lg border border-border-strong bg-card px-3 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:border-ring focus:ring-2 focus:ring-ring/30 disabled:opacity-60"
            />
          </div>
          <div>
            <label
              htmlFor="account-password"
              className="mb-1.5 block text-sm font-medium text-foreground"
            >
              Password
            </label>
            <input
              id="account-password"
              type="password"
              autoComplete={
                mode === "login" ? "current-password" : "new-password"
              }
              required
              minLength={mode === "register" ? 8 : 1}
              maxLength={128}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={pending}
              className="h-10 w-full rounded-lg border border-border-strong bg-card px-3 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:border-ring focus:ring-2 focus:ring-ring/30 disabled:opacity-60"
            />
            {mode === "register" ? (
              <p className="mt-1 text-xs text-muted-foreground">
                Use at least 8 characters.
              </p>
            ) : null}
          </div>

          {error ? (
            <p className="text-sm text-danger-fg" role="alert">
              {error}
            </p>
          ) : null}

          <button
            type="submit"
            disabled={pending}
            className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-60"
          >
            {pending
              ? "Please wait..."
              : mode === "login"
                ? "Sign in"
                : "Create account"}
          </button>
        </form>

        <p className="mt-5 text-sm text-muted-foreground">
          {mode === "login" ? "New to TraceLens?" : "Already have an account?"}{" "}
          <button
            type="button"
            onClick={() =>
              changeMode(mode === "login" ? "register" : "login")
            }
            className="font-medium text-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {mode === "login" ? "Create an account" : "Sign in"}
          </button>
        </p>
      </section>
    </main>
  );
}
