"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { apiFetch, AuthUser, clearAuth, getAuth } from "@/src/lib/auth";

interface PairResponse {
  sessionId?: string | number;
  id?: string | number;
}

export default function DashboardPage() {
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [targetEmail, setTargetEmail] = useState("");
  const [statusMsg, setStatusMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [loadingPair, setLoadingPair] = useState(false);

  useEffect(() => {
    const auth = getAuth();
    if (!auth?.token) {
      router.replace("/");
      return;
    }

    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) {
        setUser(auth);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [router]);

  async function handlePair(e: React.FormEvent) {
    e.preventDefault();
    if (!user?.token) return;

    setErrorMsg("");
    setStatusMsg("");
    setLoadingPair(true);

    try {
      const payload = { peerEmail: targetEmail.trim() };

      const data = (await apiFetch("/api/sessions/pair", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${user.token}`,
        },
        body: JSON.stringify(payload),
      })) as PairResponse;

      const sid = data.sessionId ?? data.id;
      if (!sid) {
        throw new Error("Session ID not returned by server");
      }

      setStatusMsg("Session paired! Redirecting...");
      router.push(`/session/${sid}`);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Pairing failed");
    } finally {
      setLoadingPair(false);
    }
  }

  function handleLogout() {
    clearAuth();
    router.replace("/");
  }

  if (!user) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-300">
        Loading dashboard...
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 p-6">
      <div className="max-w-2xl mx-auto rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-xl space-y-6">
        <div className="flex items-center justify-between border-b border-slate-800 pb-4">
          <div>
            <h1 className="text-xl font-semibold">Mentor-Student Dashboard</h1>
            <p className="text-sm text-slate-400">
              {user.name || user.email} •{" "}
              <span className="text-indigo-400 font-medium">{user.role}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-sm transition"
          >
            Logout
          </button>
        </div>

        <form onSubmit={handlePair} className="space-y-4">
          <div>
            <label className="block text-sm text-slate-300 mb-1">
              {user.role === "STUDENT" ? "Mentor Email" : "Student Email"}
            </label>
            <input
              type="email"
              required
              value={targetEmail}
              onChange={(e) => setTargetEmail(e.target.value)}
              placeholder={
                user.role === "STUDENT"
                  ? "mentor@example.com"
                  : "student@example.com"
              }
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm focus:outline-none focus:border-indigo-500"
            />
          </div>

          {errorMsg && (
            <p className="text-sm text-rose-400 bg-rose-950/40 border border-rose-800 rounded-lg px-3 py-2">
              {errorMsg}
            </p>
          )}

          {statusMsg && (
            <p className="text-sm text-emerald-400 bg-emerald-950/40 border border-emerald-800 rounded-lg px-3 py-2">
              {statusMsg}
            </p>
          )}

          <button
            type="submit"
            disabled={loadingPair}
            className="w-full py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 font-medium text-sm transition"
          >
            {loadingPair ? "Pairing..." : "Start / Join Session"}
          </button>
        </form>
      </div>
    </main>
  );
}