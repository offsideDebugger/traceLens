"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

const AUTH_CHANGE_EVENT = "tracelens-auth-change";

interface AuthUser {
  id: string;
  email: string;
}

export function AuthControl() {
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(null);

  useEffect(() => {
    let cancelled = false;
    const refreshUser = () => {
      void fetch("/api/auth/me", { cache: "no-store" })
        .then(async (response) =>
          response.ok ? ((await response.json()) as { user: AuthUser }) : null
        )
        .then((payload) => {
          if (!cancelled) {
            setUser(payload?.user ?? null);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setUser(null);
          }
        });
    };
    refreshUser();
    window.addEventListener(AUTH_CHANGE_EVENT, refreshUser);
    return () => {
      cancelled = true;
      window.removeEventListener(AUTH_CHANGE_EVENT, refreshUser);
    };
  }, []);

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    setUser(null);
    router.push("/login");
    router.refresh();
  }

  return (
    <div className="flex items-center gap-3">
      {user ? (
        <>
          <span className="hidden max-w-44 truncate text-xs text-muted-foreground sm:inline">
            {user.email}
          </span>
          <button
            type="button"
            onClick={logout}
            className="text-xs font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            Sign out
          </button>
        </>
      ) : (
        <Link
          href="/login"
          className="text-xs font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          Sign in
        </Link>
      )}
    </div>
  );
}
