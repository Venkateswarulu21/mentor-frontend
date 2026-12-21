"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Client, IMessage } from "@stomp/stompjs";
import * as Y from "yjs";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
} from "y-protocols/awareness";
import {
  ChatMessage,
  ExecutionResult,
  IceCandidatePayload,
  SessionDescriptionPayload,
  SignalingMessage,
} from "@/src/types/webrtc";
import { apiFetch } from "@/src/lib/auth";

interface UseWebRtcSessionOptions {
  sessionId: string;
  userEmail: string;
  userName?: string;
  token: string;
}

interface BackendChatPayload {
  id?: string;
  sessionId?: string;
  senderEmail?: string;
  senderName?: string;
  fullName?: string;
  name?: string;
  message?: string;
  text?: string;
  content?: string;
  sentAt?: string;
}

interface BackendCodePayload {
  sessionId?: string;
  senderEmail?: string;
  code?: string;
  language?: string;
  crdtType?: "update" | "sync-request" | "awareness";
  crdtData?: string;
}

interface RawExecutionResponse extends Partial<ExecutionResult> {
  stdout?: string;
  stderr?: string;
  result?: string;
  compileOutput?: string;
  error?: string;
  message?: string;
  data?: Record<string, unknown>;
  [key: string]: unknown;
}

type ExtendedSignalType = SignalingMessage["type"] | "end" | "reject";

interface ExtendedSignalingMessage extends Omit<SignalingMessage, "type"> {
  type: ExtendedSignalType;
}




export interface IncomingCallInfo {
  from: string;
  offer: SessionDescriptionPayload;
}

const STOMP_WS_URL =
  process.env.NEXT_PUBLIC_WS_URL ||
  process.env.NEXT_PUBLIC_STOMP_WS_URL ||
  "ws://localhost:8080/ws";
const RTC_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
};

const BOILERPLATE_BY_LANGUAGE: Record<string, string> = {
  java: `public class Main {
    public static void main(String[] args) {
        System.out.println("Hello, World!");
    }
}`,
  python: `def main():
    print("Hello, World!")

if __name__ == "__main__":
    main()
`,
  javascript: `function main() {
  console.log("Hello, World!");
}

main();
`,
  cpp: `#include <iostream>
using namespace std;

int main() {
    cout << "Hello, World!" << endl;
    return 0;
}
`,
};

function normalizeLanguage(lang?: string): string {
  const key = (lang || "java").trim().toLowerCase();
  if (key === "py" || key === "python") return "python";
  if (key === "js" || key === "javascript") return "javascript";
  if (key === "cpp" || key === "c++") return "cpp";
  return "java";
}

function getBoilerplate(lang?: string): string {
  return BOILERPLATE_BY_LANGUAGE[normalizeLanguage(lang)];
}

function getStorageKey(sessionId: string): string {
  return `mentorconnect_session_state_${sessionId}`;
}

function readSavedSessionState(
  sessionId: string
): { code?: string; language?: string } | null {
  if (typeof window === "undefined" || !sessionId) return null;
  try {
    const raw = window.localStorage.getItem(getStorageKey(sessionId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { code?: unknown; language?: unknown };
    return {
      code: typeof parsed.code === "string" ? parsed.code : undefined,
      language:
        typeof parsed.language === "string" ? parsed.language : undefined,
    };
  } catch {
    return null;
  }
}

function writeSavedSessionState(
  sessionId: string,
  nextCode: string,
  nextLanguage: string
): void {
  if (typeof window === "undefined" || !sessionId) return;
  try {
    window.localStorage.setItem(
      getStorageKey(sessionId),
      JSON.stringify({
        code: nextCode,
        language: normalizeLanguage(nextLanguage),
        updatedAt: Date.now(),
      })
    );
  } catch {
    return;
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function resolvePersonName(
  preferredName?: string,
  fallbackRaw?: string
): string {
  const direct = (preferredName || "").trim();
  if (direct) return direct;

  const raw = (fallbackRaw || "").trim();
  if (!raw) return "Peer";

  return raw.includes("@") ? raw.split("@")[0].trim() : raw;
}

function extractExecutionText(raw: unknown): string {
  if (raw == null) return "(No output)";
  if (typeof raw === "string") return raw.trim() || "(No output)";
  if (typeof raw !== "object") return String(raw);

  const obj = raw as RawExecutionResponse;
  const nested =
    obj.data && typeof obj.data === "object" ? obj.data : undefined;

  const keys = [
    "output",
    "stdout",
    "stderr",
    "result",
    "compileOutput",
    "compilerOutput",
    "executionOutput",
    "error",
    "message",
  ];

  const parts: string[] = [];
  for (const key of keys) {
    const top = obj[key];
    if (typeof top === "string" && top.trim()) parts.push(top);
    const sub = nested?.[key];
    if (typeof sub === "string" && sub.trim()) parts.push(sub);
  }

  if (parts.length > 0) {
    return Array.from(new Set(parts)).join("\n");
  }

  const extra = Object.entries(obj)
    .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== "")
    .map(([k, v]) =>
      typeof v === "object" ? `${k}: ${JSON.stringify(v)}` : `${k}: ${String(v)}`
    );

  return extra.length > 0 ? extra.join("\n") : "(No output)";
}

export function useWebRtcSession({
  sessionId,
  userEmail,
  userName,
  token,
}: UseWebRtcSessionOptions) {
  const [connected, setConnected] = useState(false);
  const [peerJoined, setPeerJoined] = useState(false);
  const [code, setCode] = useState(() => getBoilerplate("java"));
  const [language, setLanguage] = useState("java");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [execResult, setExecResult] = useState<ExecutionResult | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [micMuted, setMicMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [isSharingScreen, setIsSharingScreen] = useState(false);
  const [inCall, setInCall] = useState(false);
  const [callingPeer, setCallingPeer] = useState(false);
  const [incomingCall, setIncomingCall] = useState<IncomingCallInfo | null>(
    null
  );

  const [ydoc] = useState<Y.Doc>(() => new Y.Doc());
  const [awareness] = useState<Awareness>(() => new Awareness(ydoc));

  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const stompClientRef = useRef<Client | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const pendingCandidatesRef = useRef<IceCandidatePayload[]>([]);
  const seenUpdatesRef = useRef<Set<string>>(new Set());
  const initializedRef = useRef<boolean>(false);
  const suppressRemoteSyncUntilRef = useRef<number>(0);
  const localLangSelectedAtRef = useRef<number>(0);
  const lockedLanguageRef = useRef<string | null>(null);
  const codeSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const codeRef = useRef(code);
  const languageRef = useRef(language);
  const sessionIdRef = useRef(sessionId);
  const userEmailRef = useRef(userEmail);
  const userNameRef = useRef(userName);

  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  useEffect(() => {
    userEmailRef.current = userEmail;
    userNameRef.current = userName;

    awareness.setLocalStateField("user", {
      name: resolvePersonName(userName, userEmail),
      color: "#10b981",
    });
  }, [awareness, userEmail, userName]);

  const rememberUpdate = useCallback((encoded: string) => {
    const set = seenUpdatesRef.current;
    if (set.has(encoded)) return false;
    set.add(encoded);
    if (set.size > 400) {
      const first = set.values().next().value;
      if (first !== undefined) set.delete(first);
    }
    return true;
  }, []);

  const isOwnSender = useCallback((sender: string) => {
    const normalized = sender.trim().toLowerCase();
    const emailNorm = (userEmailRef.current || "").trim().toLowerCase();
    return Boolean(emailNorm && normalized === emailNorm);
  }, []);

  const applyCodeToYdoc = useCallback(
    (nextCode: string, origin: string) => {
      const yText = ydoc.getText("monaco");
      if (yText.toString() !== nextCode) {
        ydoc.transact(() => {
          yText.delete(0, yText.length);
          if (nextCode.length > 0) {
            yText.insert(0, nextCode);
          }
        }, origin);
      }
    },
    [ydoc]
  );

  const publishCodeSnapshot = useCallback(
    (nextCode: string, nextLanguage: string, crdtData?: string) => {
      const activeSid = sessionIdRef.current;
      const client = stompClientRef.current;
      if (!client || !client.connected || !activeSid) return;

      client.publish({
        destination: `/app/session/${activeSid}/code`,
        body: JSON.stringify({
          sessionId: activeSid,
          senderEmail: userEmailRef.current,
          code: nextCode,
          language: normalizeLanguage(nextLanguage),
          ...(crdtData ? { crdtType: "update", crdtData } : {}),
        } satisfies BackendCodePayload),
      });
    },
    []
  );

  const setDocAndState = useCallback(
    (
      nextCode: string,
      nextLanguage: string,
      origin: string,
      broadcast: boolean
    ) => {
      const normalizedLang = normalizeLanguage(nextLanguage);
      languageRef.current = normalizedLang;
      codeRef.current = nextCode;

      setLanguage(normalizedLang);
      setCode(nextCode);

      if (typeof window !== "undefined") {
        window.__LATEST_EDITOR_CODE__ = nextCode;
        const model = window.__MONACO_EDITOR_INSTANCE__?.getModel();
        if (model && model.getValue() !== nextCode) {
          model.setValue(nextCode);
        }
      }

      const activeSid = sessionIdRef.current;
      if (activeSid) {
        writeSavedSessionState(activeSid, nextCode, normalizedLang);
      }

      applyCodeToYdoc(nextCode, origin);

      if (broadcast) {
        publishCodeSnapshot(nextCode, normalizedLang);
      }
    },
    [applyCodeToYdoc, publishCodeSnapshot]
  );

  useEffect(() => {
    const yText = ydoc.getText("monaco");

    const handleDocUpdate = (update: Uint8Array, origin: unknown) => {
      const currentText = yText.toString();
      codeRef.current = currentText;
      setCode(currentText);

      if (typeof window !== "undefined") {
        window.__LATEST_EDITOR_CODE__ = currentText;
      }

      const activeSid = sessionIdRef.current;
      if (activeSid) {
        writeSavedSessionState(activeSid, currentText, languageRef.current);
      }

      if (origin === "remote" || origin === "init" || origin === "local-prop") {
        return;
      }

      const encoded = uint8ToBase64(update);
      rememberUpdate(encoded);
      publishCodeSnapshot(currentText, languageRef.current, encoded);
    };

    const handleAwarenessUpdate = (
      {
        added,
        updated,
        removed,
      }: { added: number[]; updated: number[]; removed: number[] },
      origin: unknown
    ) => {
      if (origin === "remote") return;
      const changedClients = added.concat(updated).concat(removed);
      if (changedClients.length === 0) return;

      const activeSid = sessionIdRef.current;
      const client = stompClientRef.current;
      if (client && client.connected && activeSid) {
        const encoded = encodeAwarenessUpdate(awareness, changedClients);
        client.publish({
          destination: `/app/session/${activeSid}/code`,
          body: JSON.stringify({
            sessionId: activeSid,
            senderEmail: userEmailRef.current,
            crdtType: "awareness",
            crdtData: uint8ToBase64(encoded),
          } satisfies BackendCodePayload),
        });
      }
    };

    ydoc.on("update", handleDocUpdate);
    awareness.on("update", handleAwarenessUpdate);

    return () => {
      ydoc.off("update", handleDocUpdate);
      awareness.off("update", handleAwarenessUpdate);
    };
  }, [awareness, publishCodeSnapshot, rememberUpdate, ydoc]);

  useEffect(() => {
    if (!sessionId || !token) return;
    if (initializedRef.current) return;
    initializedRef.current = true;

    let cancelled = false;
    const localSaved = readSavedSessionState(sessionId);
    const initialLang = normalizeLanguage(localSaved?.language);
    const initialText =
      typeof localSaved?.code === "string" && localSaved.code.trim().length > 0
        ? localSaved.code
        : getBoilerplate(initialLang);

    setDocAndState(initialText, initialLang, "init", false);

    async function loadSavedSnapshot() {
      if (
        typeof localSaved?.code === "string" &&
        localSaved.code.trim().length > 0
      ) {
        return;
      }

      try {
        const saved = await apiFetch<BackendCodePayload>(
          `/api/sessions/${encodeURIComponent(sessionId)}/snapshot`,
          { method: "GET" }
        );
        if (cancelled || !saved) return;

        const nextLang = normalizeLanguage(saved.language || initialLang);
        const nextText =
          typeof saved.code === "string" && saved.code.trim().length > 0
            ? saved.code
            : getBoilerplate(nextLang);

        setDocAndState(nextText, nextLang, "init", false);
      } catch {
        return;
      }
    }

    void loadSavedSnapshot();

    return () => {
      cancelled = true;
    };
  }, [sessionId, setDocAndState, token]);

  const publishVideoSignal = useCallback((msg: ExtendedSignalingMessage) => {
    const activeSid = sessionIdRef.current;
    const client = stompClientRef.current;
    if (client && client.connected && activeSid) {
      client.publish({
        destination: `/app/session/${activeSid}/video`,
        body: JSON.stringify(msg),
      });
    }
  }, []);

  const attachLocalPreview = useCallback((stream: MediaStream | null) => {
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = stream;
      if (stream) {
        void localVideoRef.current.play().catch(() => {});
      }
    }
  }, []);

  const ensurePeerConnection = useCallback(() => {
    if (pcRef.current) return pcRef.current;

    const pc = new RTCPeerConnection(RTC_CONFIG);

    const activeVideoTrack =
      screenStreamRef.current?.getVideoTracks()[0] ||
      localStreamRef.current?.getVideoTracks()[0];
    const activeAudioTrack = localStreamRef.current?.getAudioTracks()[0];

    if (activeVideoTrack) {
      pc.addTrack(
        activeVideoTrack,
        screenStreamRef.current || localStreamRef.current!
      );
    }
    if (activeAudioTrack && localStreamRef.current) {
      pc.addTrack(activeAudioTrack, localStreamRef.current);
    }

    pc.ontrack = (event) => {
      if (remoteVideoRef.current && event.streams[0]) {
        remoteVideoRef.current.srcObject = event.streams[0];
        void remoteVideoRef.current.play().catch(() => {});
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        const candidatePayload: IceCandidatePayload = {
          candidate: event.candidate.candidate,
          sdpMid: event.candidate.sdpMid,
          sdpMLineIndex: event.candidate.sdpMLineIndex,
        };
        publishVideoSignal({
          type: "ice-candidate",
          sessionId: sessionIdRef.current,
          senderEmail: userEmailRef.current,
          payload: candidatePayload,
        });
      }
    };

    pcRef.current = pc;
    return pc;
  }, [publishVideoSignal]);

  const createOffer = useCallback(async () => {
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    pendingCandidatesRef.current = [];

    const pc = ensurePeerConnection();
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    setCallingPeer(true);

    const payload: SessionDescriptionPayload = {
      type: "offer",
      sdp: offer.sdp || "",
    };

    publishVideoSignal({
      type: "offer",
      sessionId: sessionIdRef.current,
      senderEmail: userEmailRef.current,
      payload,
    });
  }, [ensurePeerConnection, publishVideoSignal]);

  const startLocalMedia = useCallback(async () => {
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true,
      });
      setCameraOff(false);
      setError(null);
    } catch {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: false,
          audio: true,
        });
        setCameraOff(true);
        setError(
          "Camera unavailable or in use by another tab. Audio/Screen share can still be used."
        );
      } catch (err: unknown) {
        setError(
          err instanceof Error
            ? err.message
            : "Failed to access camera/microphone"
        );
        return;
      }
    }

    localStreamRef.current = stream;
    setMicMuted(false);

    if (!screenStreamRef.current) {
      attachLocalPreview(stream);
    }

    const pc = ensurePeerConnection();
    stream.getTracks().forEach((track) => {
      const alreadyAdded = pc
        .getSenders()
        .some((sender) => sender.track?.id === track.id);
      if (!alreadyAdded) {
        pc.addTrack(track, stream!);
      }
    });
  }, [attachLocalPreview, ensurePeerConnection]);

  const startCall = useCallback(async () => {
    setError(null);
    setCallingPeer(true);
    if (!localStreamRef.current) {
      await startLocalMedia();
    }
    await createOffer();
  }, [createOffer, startLocalMedia]);

  const acceptIncomingCall = useCallback(async () => {
    if (!incomingCall) return;

    const currentIncoming = incomingCall;
    setIncomingCall(null);
    setError(null);

    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    pendingCandidatesRef.current = [];

    if (!localStreamRef.current) {
      await startLocalMedia();
    }

    const pc = ensurePeerConnection();
    await pc.setRemoteDescription(
      new RTCSessionDescription({
        type: "offer",
        sdp: currentIncoming.offer.sdp,
      })
    );

    while (pendingCandidatesRef.current.length > 0) {
      const c = pendingCandidatesRef.current.shift()!;
      await pc.addIceCandidate(new RTCIceCandidate(c));
    }

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    setInCall(true);
    setCallingPeer(false);

    publishVideoSignal({
      type: "answer",
      sessionId: sessionIdRef.current,
      senderEmail: userEmailRef.current,
      payload: {
        type: "answer",
        sdp: answer.sdp || "",
      } satisfies SessionDescriptionPayload,
    });
  }, [ensurePeerConnection, incomingCall, publishVideoSignal, startLocalMedia]);

  const rejectIncomingCall = useCallback(() => {
    if (!incomingCall) return;
    setIncomingCall(null);
    publishVideoSignal({
      type: "reject",
      sessionId: sessionIdRef.current,
      senderEmail: userEmailRef.current,
    });
  }, [incomingCall, publishVideoSignal]);

  const stopScreenShare = useCallback(async () => {
    screenStreamRef.current?.getTracks().forEach((track) => track.stop());
    screenStreamRef.current = null;
    setIsSharingScreen(false);

    const cameraTrack = localStreamRef.current?.getVideoTracks()[0] || null;
    attachLocalPreview(localStreamRef.current);

    const pc = pcRef.current;
    if (pc) {
      const videoSender = pc
        .getSenders()
        .find((s) => s.track?.kind === "video");
      if (videoSender) {
        await videoSender.replaceTrack(cameraTrack);
      }
    }
  }, [attachLocalPreview]);

  const toggleScreenShare = useCallback(async () => {
    if (isSharingScreen) {
      await stopScreenShare();
      return;
    }

    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
      });

      const screenTrack = displayStream.getVideoTracks()[0];
      if (!screenTrack) return;

      screenStreamRef.current = displayStream;
      setIsSharingScreen(true);
      setInCall(true);
      setError(null);

      attachLocalPreview(displayStream);

      const pc = ensurePeerConnection();
      const videoSender = pc
        .getSenders()
        .find((s) => s.track?.kind === "video");

      if (videoSender) {
        await videoSender.replaceTrack(screenTrack);
      } else {
        pc.addTrack(screenTrack, displayStream);
        await createOffer();
      }

      screenTrack.onended = () => {
        void stopScreenShare();
      };
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === "NotAllowedError") {
        return;
      }
      setError(
        err instanceof Error ? err.message : "Unable to start screen sharing"
      );
    }
  }, [
    attachLocalPreview,
    createOffer,
    ensurePeerConnection,
    isSharingScreen,
    stopScreenShare,
  ]);

  const toggleMute = useCallback(() => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const nextMuted = !micMuted;
    stream.getAudioTracks().forEach((track) => {
      track.enabled = !nextMuted;
    });
    setMicMuted(nextMuted);
  }, [micMuted]);

  const toggleCamera = useCallback(async () => {
    const stream = localStreamRef.current;
    const existingVideoTrack = stream?.getVideoTracks()[0];

    if (!existingVideoTrack) {
      try {
        const camStream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false,
        });
        const newVideoTrack = camStream.getVideoTracks()[0];
        if (!newVideoTrack) return;

        if (localStreamRef.current) {
          localStreamRef.current.addTrack(newVideoTrack);
        } else {
          localStreamRef.current = camStream;
        }

        if (!screenStreamRef.current) {
          attachLocalPreview(localStreamRef.current);
        }

        const pc = pcRef.current;
        if (pc) {
          const videoSender = pc
            .getSenders()
            .find((s) => s.track?.kind === "video");
          if (videoSender) {
            await videoSender.replaceTrack(newVideoTrack);
          } else {
            pc.addTrack(newVideoTrack, localStreamRef.current);
          }
        }
        setCameraOff(false);
        setError(null);
      } catch (err: unknown) {
        setError(
          err instanceof Error
            ? err.message
            : "Camera is in use by another window or blocked"
        );
      }
      return;
    }

    const nextOff = !cameraOff;
    existingVideoTrack.enabled = !nextOff;
    setCameraOff(nextOff);
  }, [attachLocalPreview, cameraOff]);

  const cleanupCallMedia = useCallback(() => {
    screenStreamRef.current?.getTracks().forEach((track) => track.stop());
    screenStreamRef.current = null;
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    pendingCandidatesRef.current = [];
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = null;
    }
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = null;
    }
    pcRef.current?.close();
    pcRef.current = null;
    setInCall(false);
    setCallingPeer(false);
    setIncomingCall(null);
    setMicMuted(false);
    setCameraOff(false);
    setIsSharingScreen(false);
  }, []);

  const endCall = useCallback(() => {
    publishVideoSignal({
      type: "end",
      sessionId: sessionIdRef.current,
      senderEmail: userEmailRef.current,
    });
    cleanupCallMedia();
  }, [cleanupCallMedia, publishVideoSignal]);

  useEffect(() => {
    if (!sessionId || !token) return;

    const client = new Client({
      brokerURL: STOMP_WS_URL,
      connectHeaders: {
        Authorization: `Bearer ${token}`,
      },
      reconnectDelay: 5000,
      onConnect: () => {
        setConnected(true);
        setError(null);

        client.subscribe(
          `/topic/session/${sessionId}/chat`,
          (frame: IMessage) => {
            try {
              const incoming = JSON.parse(frame.body) as BackendChatPayload;
              const bodyText =
                incoming.message || incoming.text || incoming.content || "";
              if (!bodyText.trim()) return;

              const rawSender =
                incoming.fullName ||
                incoming.senderName ||
                incoming.name ||
                incoming.senderEmail ||
                "Peer";
              const own = isOwnSender(incoming.senderEmail || rawSender);
              const displaySender = own
                ? resolvePersonName(userNameRef.current, rawSender)
                : resolvePersonName(
                    incoming.fullName || incoming.senderName || incoming.name,
                    incoming.senderEmail
                  );
              const timestamp =
                incoming.sentAt ||
                new Date().toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                });
              const msgId =
                incoming.id ||
                `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

              setMessages((prev) => {
                if (
                  prev.some(
                    (m) =>
                      m.id === msgId ||
                      (m.text.trim() === bodyText.trim() &&
                        m.timestamp === timestamp &&
                        (isOwnSender(m.sender) === own ||
                          m.sender.trim().toLowerCase() ===
                            displaySender.trim().toLowerCase()))
                  )
                ) {
                  return prev;
                }
                return [
                  ...prev,
                  {
                    id: msgId,
                    sender: displaySender,
                    text: bodyText,
                    timestamp,
                  },
                ];
              });
            } catch {
              return;
            }
          }
        );

        client.subscribe(
          `/topic/session/${sessionId}/code`,
          (frame: IMessage) => {
            try {
              const incoming = JSON.parse(frame.body) as BackendCodePayload;
              const fromSelf =
                Boolean(incoming.senderEmail) &&
                isOwnSender(incoming.senderEmail!);

              if (incoming.crdtType === "awareness" && incoming.crdtData) {
                if (!fromSelf) {
                  applyAwarenessUpdate(
                    awareness,
                    base64ToUint8(incoming.crdtData),
                    "remote"
                  );
                }
                return;
              }

              if (incoming.crdtType === "sync-request") {
                if (!fromSelf) {
                  const currentDoc = codeRef.current;
                  if (currentDoc.length > 0) {
                    publishCodeSnapshot(currentDoc, languageRef.current);
                  }
                }
                return;
              }

              if (fromSelf) {
                return;
              }

              const incomingLang = incoming.language
                ? normalizeLanguage(incoming.language)
                : null;

              if (typeof incoming.code === "string") {
                const recentlyLocked =
                  Date.now() - localLangSelectedAtRef.current < 2500;
                const isDefaultJavaEcho =
                  recentlyLocked &&
                  lockedLanguageRef.current &&
                  lockedLanguageRef.current !== "java" &&
                  incomingLang === "java" &&
                  incoming.code === getBoilerplate("java");
                if (isDefaultJavaEcho) {
                  return;
                }

                const nextLang = incomingLang || languageRef.current;
                if (
                  incoming.code === codeRef.current &&
                  nextLang === languageRef.current
                ) {
                  return;
                }
                lockedLanguageRef.current = nextLang;
                setDocAndState(incoming.code, nextLang, "remote", false);
                return;
              }

              if (incoming.crdtType === "update" && incoming.crdtData) {
                if (!rememberUpdate(incoming.crdtData)) {
                  return;
                }
                Y.applyUpdate(
                  ydoc,
                  base64ToUint8(incoming.crdtData),
                  "remote"
                );
                const nextText = ydoc.getText("monaco").toString();
                const nextLang = incomingLang || languageRef.current;
                setDocAndState(nextText, nextLang, "remote", false);
                return;
              }

              if (incomingLang && incomingLang !== languageRef.current) {
                lockedLanguageRef.current = incomingLang;
                setDocAndState(
                  getBoilerplate(incomingLang),
                  incomingLang,
                  "remote",
                  false
                );
              }
            } catch {
              return;
            }
          }
        );

        client.subscribe(
          `/topic/session/${sessionId}/video`,
          async (frame: IMessage) => {
            try {
              const msg = JSON.parse(frame.body) as ExtendedSignalingMessage;
              if (msg.senderEmail && isOwnSender(msg.senderEmail)) return;

              if (msg.type === "join") {
                setPeerJoined(true);
              } else if (msg.type === "leave") {
                setPeerJoined(false);
              } else if (msg.type === "end") {
                cleanupCallMedia();
              } else if (msg.type === "reject") {
                cleanupCallMedia();
                setError("Peer declined the call.");
              } else if (
                msg.type === "offer" &&
                typeof msg.payload === "object" &&
                msg.payload !== null
              ) {
                const desc = msg.payload as SessionDescriptionPayload;
                setIncomingCall({
                  from: resolvePersonName(undefined, msg.senderEmail),
                  offer: desc,
                });
              } else if (
                msg.type === "answer" &&
                typeof msg.payload === "object" &&
                msg.payload !== null
              ) {
                const desc = msg.payload as SessionDescriptionPayload;
                const pc = ensurePeerConnection();
                await pc.setRemoteDescription(
                  new RTCSessionDescription({ type: "answer", sdp: desc.sdp })
                );

                while (pendingCandidatesRef.current.length > 0) {
                  const c = pendingCandidatesRef.current.shift()!;
                  await pc.addIceCandidate(new RTCIceCandidate(c));
                }

                setCallingPeer(false);
                setInCall(true);
              } else if (
                msg.type === "ice-candidate" &&
                typeof msg.payload === "object" &&
                msg.payload !== null
              ) {
                const cand = msg.payload as IceCandidatePayload;
                const pc = ensurePeerConnection();
                if (pc.remoteDescription) {
                  await pc.addIceCandidate(new RTCIceCandidate(cand));
                } else {
                  pendingCandidatesRef.current.push(cand);
                }
              }
            } catch {
              return;
            }
          }
        );

        client.publish({
          destination: `/app/session/${sessionId}/code`,
          body: JSON.stringify({
            sessionId,
            senderEmail: userEmailRef.current,
            crdtType: "sync-request",
          } satisfies BackendCodePayload),
        });

        client.publish({
          destination: `/app/session/${sessionId}/video`,
          body: JSON.stringify({
            type: "join",
            sessionId,
            senderEmail: userEmailRef.current,
          } satisfies SignalingMessage),
        });
      },
      onDisconnect: () => {
        setConnected(false);
      },
      onStompError: (frame) => {
        setConnected(false);
        setError(frame.headers["message"] || "STOMP broker error");
      },
      onWebSocketError: () => {
        setConnected(false);
        setError("WebSocket connection error");
      },
    });

    stompClientRef.current = client;
    client.activate();

    return () => {
      if (codeSyncTimerRef.current) {
        clearTimeout(codeSyncTimerRef.current);
        codeSyncTimerRef.current = null;
      }
      if (client.connected) {
        client.publish({
          destination: `/app/session/${sessionId}/video`,
          body: JSON.stringify({
            type: "leave",
            sessionId,
            senderEmail: userEmailRef.current,
          } satisfies SignalingMessage),
        });
      }
      void client.deactivate();
      stompClientRef.current = null;
      cleanupCallMedia();
    };
  }, [
    awareness,
    cleanupCallMedia,
    ensurePeerConnection,
    isOwnSender,
    publishCodeSnapshot,
    rememberUpdate,
    sessionId,
    setDocAndState,
    token,
    ydoc,
  ]);

  const updateCode = useCallback(
    (nextCode: string) => {
      if (nextCode === codeRef.current) return;
      codeRef.current = nextCode;
      setCode(nextCode);
      if (typeof window !== "undefined") {
        window.__LATEST_EDITOR_CODE__ = nextCode;
      }
      const activeSid = sessionIdRef.current;
      if (activeSid) {
        writeSavedSessionState(activeSid, nextCode, languageRef.current);
      }
      applyCodeToYdoc(nextCode, "local-prop");

      if (codeSyncTimerRef.current) {
        clearTimeout(codeSyncTimerRef.current);
      }
      codeSyncTimerRef.current = setTimeout(() => {
        publishCodeSnapshot(codeRef.current, languageRef.current);
      }, 120);
    },
    [applyCodeToYdoc, publishCodeSnapshot]
  );

  const changeLanguage = useCallback(
    (nextLanguage: string) => {
      const normalized = normalizeLanguage(nextLanguage);
      const boilerplate = getBoilerplate(normalized);
      suppressRemoteSyncUntilRef.current = Date.now() + 1500;
      localLangSelectedAtRef.current = Date.now();
      lockedLanguageRef.current = normalized;
      setDocAndState(boilerplate, normalized, "local-prop", true);
    },
    [setDocAndState]
  );

  const sendChatMessage = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;

      const sentAt = new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      });

      const senderLabel = resolvePersonName(
        userNameRef.current,
        userEmailRef.current
      );
      const msgId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      const chatMsg: ChatMessage = {
        id: msgId,
        sender: senderLabel,
        text: trimmed,
        timestamp: sentAt,
      };

      setMessages((prev) =>
        prev.some((m) => m.id === msgId) ? prev : [...prev, chatMsg]
      );

      const activeSid = sessionIdRef.current;
      const client = stompClientRef.current;
      if (client && client.connected && activeSid) {
        client.publish({
          destination: `/app/session/${activeSid}/chat`,
          body: JSON.stringify({
            id: msgId,
            sessionId: activeSid,
            senderEmail: userEmailRef.current,
            senderName: senderLabel,
            fullName: senderLabel,
            message: trimmed,
            sentAt,
          } satisfies BackendChatPayload),
        });
      } else {
        setError("WebSocket not connected yet. Unable to send chat message.");
      }
    },
    []
  );

  const executeCode = useCallback(async () => {
    setIsRunning(true);
    setError(null);

    const monacoValue =
      typeof window !== "undefined"
        ? window.__MONACO_EDITOR_INSTANCE__?.getValue() ||
          window.__LATEST_EDITOR_CODE__ ||
          ""
        : "";
    const yTextCode = ydoc.getText("monaco").toString();
    const currentCode = monacoValue || yTextCode || codeRef.current;
    const currentLang = normalizeLanguage(languageRef.current);
    const activeSid = sessionIdRef.current;
    const endpoint = `/api/sessions/${encodeURIComponent(activeSid)}/execute`;

    if (!currentCode.trim()) {
      setExecResult({ output: "(No output) - Editor code is empty." });
      setIsRunning(false);
      return;
    }

    try {
      const raw = await apiFetch<RawExecutionResponse | string>(endpoint, {
        method: "POST",
        body: JSON.stringify({
          sessionId: activeSid,
          language: currentLang,
          code: currentCode,
        }),
      });

      const formatted = extractExecutionText(raw);
      setExecResult({ output: formatted });
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : "Code execution failed";
      setError(msg);
      setExecResult({ output: `Error: ${msg}` });
    } finally {
      setIsRunning(false);
    }
  }, [ydoc]);

  return {
    connected,
    peerJoined,
    code,
    language,
    setLanguage: changeLanguage,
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
    startLocalMedia,
    createOffer,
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
  };
}