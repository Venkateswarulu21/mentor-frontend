export interface IceCandidatePayload {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
}

export interface SessionDescriptionPayload {
  type: "offer" | "answer";
  sdp: string;
}

export interface SignalingMessage {
  type:
    | "join"
    | "offer"
    | "answer"
    | "ice-candidate"
    | "code-update"
    | "chat-message"
    | "leave";
  sessionId: string;
  senderEmail?: string;
  payload?: unknown;
}

export interface ChatMessage {
  id: string;
  sender: string;
  text: string;
  timestamp: string;
}

export interface ExecutionResult {
  stdout?: string;
  stderr?: string;
  output?: string;
  exitCode?: number;
}