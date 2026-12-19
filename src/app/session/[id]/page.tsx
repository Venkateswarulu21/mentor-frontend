"use client";

import React, { Suspense, useState, useSyncExternalStore } from "react";
import { useParams, useRouter } from "next/navigation";
import { useWebRtcSession } from "@/src/hooks/useWebRtcSession";
import { CodePairEditor } from "@/src/components/CodePairEditor";
import { clearAuth } from "@/src/lib/auth";

interface AuthInfo {
  token: string;
  userEmail: string;
  userName: string;
  userRole: string;
  ready: boolean;
}

const SERVER_AUTH: AuthInfo = {
  token: "",
  userEmail: "",
  userName: "Loading...",
  userRole: "",
  ready: false,
};

let cachedRawAuth: string | null | undefined;
let cachedAuthInfo: AuthInfo = SERVER_AUTH;

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(base64)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function parseJsonObject(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function getStringField(
  obj: Record<string, unknown> | null,
  keys: string[]
): string {
  if (!obj) return "";
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim()) {
      return val.trim();
    }
  }
  const nestedUser =
    typeof obj.user === "object" && obj.user !== null
      ? (obj.user as Record<string, unknown>)
      : null;
  if (nestedUser) {
    for (const key of keys) {
      const val = nestedUser[key];
      if (typeof val === "string" && val.trim()) {
        return val.trim();
      }
    }
  }
  return "";
}

function getStorageValue(key: string): string | null {
  return sessionStorage.getItem(key) ?? localStorage.getItem(key);
}

function getClientAuthSnapshot(): AuthInfo {
  const raw = getStorageValue("mentor_platform_auth");
  if (raw === cachedRawAuth) {
    return cachedAuthInfo;
  }
  cachedRawAuth = raw;

  const authObj = parseJsonObject(raw);

  const storedToken =
    getStringField(authObj, ["token", "accessToken", "jwt"]) ||
    getStorageValue("token") ||
    "";

  const payload = storedToken ? decodeJwtPayload(storedToken) : null;
  const payloadSub = typeof payload?.sub === "string" ? payload.sub : "";
  const payloadFullName =
    typeof payload?.fullName === "string" ? payload.fullName : "";
  const payloadName =
    payloadFullName || (typeof payload?.name === "string" ? payload.name : "");
  const payloadRole =
    typeof payload?.role === "string"
      ? payload.role
      : Array.isArray(payload?.roles) && typeof payload.roles[0] === "string"
        ? payload.roles[0]
        : "";

  const email =
    getStringField(authObj, ["userEmail", "email"]) ||
    getStorageValue("userEmail") ||
    getStorageValue("email") ||
    (payloadSub.includes("@") ? payloadSub : "") ||
    "";

  const name =
    getStringField(authObj, ["fullName", "userName", "name"]) ||
    getStorageValue("fullName") ||
    getStorageValue("userName") ||
    getStorageValue("name") ||
    payloadName ||
    (email ? email.split("@")[0] : "Guest");

  const role =
    getStringField(authObj, ["userRole", "role", "authority"]) ||
    getStorageValue("userRole") ||
    getStorageValue("role") ||
    payloadRole ||
    "";

  cachedAuthInfo = {
    token: storedToken,
    userEmail: email,
    userName: name,
    userRole: String(role).replace("ROLE_", ""),
    ready: true,
  };

  return cachedAuthInfo;
}

function getServerAuthSnapshot(): AuthInfo {
  return SERVER_AUTH;
}

function subscribeToStorage(callback: () => void) {
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener("storage", callback);
  };
}

function SessionRoomContent() {
  const params = useParams<{ id?: string; sessionId?: string }>();
  const router = useRouter();
  const sessionId = params?.id || params?.sessionId || "";

  const authInfo = useSyncExternalStore(
    subscribeToStorage,
    getClientAuthSnapshot,
    getServerAuthSnapshot
  );

  const [chatInput, setChatInput] = useState("");

  const {
    connected,
    peerJoined,
    code,
    language,
    setLanguage,
    messages,
    execResult,
    isRunning,
    error,
    micMuted,
    cameraOff,
    isSharingScreen,
    inCall,
    callingPeer,
    incomingCall,
    ydoc,
    awareness,
    localVideoRef,
    remoteVideoRef,
    startCall,
    acceptIncomingCall,
    rejectIncomingCall,
    toggleScreenShare,
    toggleMute,
    toggleCamera,
    endCall,
    updateCode,
    sendChatMessage,
    executeCode,
  } = useWebRtcSession({
    sessionId: authInfo.ready ? sessionId : "",
    userEmail: authInfo.userEmail,
    userName: authInfo.userName,
    token: authInfo.token,
  });

  const handleLanguageSelect = (nextLang: string) => {
    setLanguage(nextLang.trim().toLowerCase());
  };

  const handleLogout = () => {
    endCall();
    cachedRawAuth = undefined;
    cachedAuthInfo = SERVER_AUTH;
    clearAuth();
    for (const key of [
      "token",
      "userEmail",
      "userName",
      "fullName",
      "userRole",
    ]) {
      sessionStorage.removeItem(key);
      localStorage.removeItem(key);
    }
    router.push("/");
  };

  const handleSendChat = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim()) return;
    sendChatMessage(chatInput);
    setChatInput("");
  };

  const selfNames = new Set(
    [authInfo.userName, authInfo.userEmail]
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean)
  );

  const isMessageFromSelf = (sender: string) => {
    const s = sender.trim().toLowerCase();
    return Boolean(s && selfNames.has(s));
  };

  return (
    <div className="flex h-screen w-screen flex-col bg-zinc-950 text-zinc-100">
      <header className="flex h-12 items-center justify-between border-b border-zinc-800 bg-zinc-900 px-4">
        <div className="flex items-center gap-3">
          <span className="font-semibold tracking-wide text-emerald-400">
            CODE PAIR
          </span>
          <span
            className={`h-2.5 w-2.5 rounded-full ${
              connected ? "bg-emerald-500" : "bg-rose-500"
            }`}
            title={connected ? "Connected" : "Disconnected"}
          />
          <span className="rounded border border-zinc-700 bg-zinc-800 px-2.5 py-0.5 text-xs font-medium text-zinc-100">
            {authInfo.userName}
            {authInfo.userRole ? ` • ${authInfo.userRole}` : ""}
          </span>
          {peerJoined && (
            <span className="rounded bg-emerald-950 px-2 py-0.5 text-xs text-emerald-300">
              Peer joined
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <select
            value={language}
            onChange={(e) => handleLanguageSelect(e.target.value)}
            className="rounded border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-sm text-zinc-100 outline-none"
          >
            <option value="java">Java</option>
            <option value="python">Python</option>
            <option value="javascript">JavaScript</option>
            <option value="cpp">C++</option>
          </select>

          <button
            type="button"
            onClick={executeCode}
            disabled={isRunning}
            className="rounded bg-emerald-600 px-3 py-1 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {isRunning ? "Running..." : "Run"}
          </button>

          <button
            type="button"
            onClick={handleLogout}
            className="rounded border border-zinc-700 bg-zinc-800 px-3 py-1 text-sm font-medium text-zinc-200 hover:border-rose-600 hover:bg-rose-600 hover:text-white"
          >
            Logout
          </button>
        </div>
      </header>

      {incomingCall && (
        <div className="flex items-center justify-between border-b border-blue-700 bg-blue-950/80 px-4 py-2 text-xs text-blue-100">
          <span>
            Incoming call from <strong>{incomingCall.from}</strong>. Camera will
            open when you accept.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={acceptIncomingCall}
              className="rounded bg-emerald-600 px-3 py-1 text-xs font-medium text-white hover:bg-emerald-500"
            >
              Accept
            </button>
            <button
              type="button"
              onClick={rejectIncomingCall}
              className="rounded bg-rose-600 px-3 py-1 text-xs font-medium text-white hover:bg-rose-500"
            >
              Reject
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="border-b border-rose-800 bg-rose-950/70 px-4 py-1.5 text-xs text-rose-200">
          {error}
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col border-r border-zinc-800">
          <div className="min-h-0 flex-1">
            <CodePairEditor
              code={code}
              language={language}
              onChange={updateCode}
              ydoc={ydoc}
              awareness={awareness}
            />
          </div>

          <div className="h-40 overflow-auto border-t border-zinc-800 bg-zinc-900/80 p-3 font-mono text-xs">
            <div className="mb-1 font-semibold text-zinc-400">Output</div>
            {execResult ? (
              <pre className="whitespace-pre-wrap text-zinc-200">
                {execResult.output || ""}
              </pre>
            ) : (
              <div className="text-zinc-500">No output yet.</div>
            )}
          </div>
        </div>

        <aside className="flex w-[26rem] flex-col bg-zinc-900">
          <div className="border-b border-zinc-800 p-3">
            <div className="grid grid-cols-2 gap-2.5">
              <div className="relative">
                <video
                  ref={localVideoRef}
                  autoPlay
                  playsInline
                  muted
                  className="h-36 w-full rounded bg-black object-cover"
                />
                <span className="absolute bottom-1.5 left-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-zinc-200">
                  {isSharingScreen ? "You (Screen)" : "You"}
                </span>
              </div>

              <div className="relative">
                <video
                  ref={remoteVideoRef}
                  autoPlay
                  playsInline
                  className="h-36 w-full rounded bg-black object-cover"
                />
                <span className="absolute bottom-1.5 left-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-zinc-200">
                  Peer
                </span>
              </div>
            </div>

            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              {callingPeer ? (
                <>
                  <span className="text-xs text-blue-300">Calling peer...</span>
                  <button
                    type="button"
                    onClick={endCall}
                    className="rounded bg-rose-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-rose-500"
                  >
                    Cancel
                  </button>
                </>
              ) : !inCall ? (
                <button
                  type="button"
                  onClick={startCall}
                  className="rounded bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-500"
                >
                  Start Call
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={toggleMute}
                    className="rounded bg-zinc-800 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-700"
                  >
                    {micMuted ? "Unmute" : "Mute"}
                  </button>
                  <button
                    type="button"
                    onClick={toggleCamera}
                    className="rounded bg-zinc-800 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-700"
                  >
                    {cameraOff ? "Cam On" : "Cam Off"}
                  </button>
                  <button
                    type="button"
                    onClick={toggleScreenShare}
                    className={`rounded px-2.5 py-1 text-xs font-medium ${
                      isSharingScreen
                        ? "bg-amber-600 text-white hover:bg-amber-500"
                        : "bg-zinc-800 text-zinc-200 hover:bg-zinc-700"
                    }`}
                  >
                    {isSharingScreen ? "Stop Share" : "Share Screen"}
                  </button>
                  <button
                    type="button"
                    onClick={endCall}
                    className="rounded bg-rose-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-rose-500"
                  >
                    End
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="flex min-h-0 flex-1 flex-col p-3">
            <div className="mb-2 text-xs font-semibold text-zinc-400">
              Chat
            </div>
            <div className="flex-1 space-y-2 overflow-y-auto pr-1 text-xs">
              {messages.map((m) => {
                const isSelf = isMessageFromSelf(m.sender);
                return (
                  <div
                    key={m.id}
                    className={`flex ${isSelf ? "justify-end" : "justify-start"}`}
                  >
                    <div
                      className={`max-w-[80%] rounded-lg border px-3 py-2 ${
                        isSelf
                          ? "border-emerald-700/70 bg-emerald-950/70 text-emerald-50"
                          : "border-zinc-800 bg-zinc-950 text-zinc-100"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3 text-[10px] text-zinc-400">
                        <span className="font-medium">{m.sender}</span>
                        <span>{m.timestamp}</span>
                      </div>
                      <div className="mt-1 break-words text-xs">{m.text}</div>
                    </div>
                  </div>
                );
              })}
            </div>

            <form onSubmit={handleSendChat} className="mt-2 flex gap-2">
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder="Type a message..."
                className="flex-1 rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
              />
              <button
                type="submit"
                className="rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
              >
                Send
              </button>
            </form>
          </div>
        </aside>
      </div>
    </div>
  );
}

export default function SessionRoomPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-screen w-screen items-center justify-center bg-zinc-950 text-sm text-zinc-400">
          Loading session room...
        </div>
      }
    >
      <SessionRoomContent />
    </Suspense>
  );
}