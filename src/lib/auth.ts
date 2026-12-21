export type UserRole = "STUDENT" | "MENTOR";

export interface AuthUser {
  token: string;
  email: string;
  name?: string;
  fullName?: string;
  userName?: string;
  role: UserRole;
}

const AUTH_STORAGE_KEY = "mentor_platform_auth";

function sanitizeApiBaseUrl(rawUrl: string | undefined): string {
  const fallback = "http://localhost:8080";
  let value = (rawUrl || fallback).trim();

  // Strip accidental markdown link syntax like [url](url) if ever present
  const mdMatch = value.match(/^\[[^\]]*\]\(([^)]+)\)$/);
  if (mdMatch?.[1]) {
    value = mdMatch[1].trim();
  }

  value = value.replace(/\/+$/, "");

  if (value.startsWith("wss://")) {
    value = `https://${value.slice("wss://".length)}`;
  } else if (value.startsWith("ws://")) {
    value = `http://${value.slice("ws://".length)}`;
  }

  return value || fallback;
}

const API_BASE_URL = sanitizeApiBaseUrl(process.env.NEXT_PUBLIC_API_URL);

function normalizeUser(rawUser: AuthUser): AuthUser {
  const resolvedName =
    rawUser.fullName?.trim() ||
    rawUser.name?.trim() ||
    rawUser.userName?.trim() ||
    "";

  return {
    ...rawUser,
    name: resolvedName || rawUser.name,
  };
}

function parseAuthJson(raw: string | null): AuthUser | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as AuthUser;
    if (!parsed || typeof parsed !== "object") return null;
    return normalizeUser(parsed);
  } catch {
    return null;
  }
}

export function saveAuth(user: AuthUser): void {
  if (typeof window === "undefined") return;
  const normalized = normalizeUser(user);
  const serialized = JSON.stringify(normalized);
  sessionStorage.setItem(AUTH_STORAGE_KEY, serialized);
  localStorage.setItem(AUTH_STORAGE_KEY, serialized);
  if (normalized.name) {
    sessionStorage.setItem("userName", normalized.name);
    sessionStorage.setItem("fullName", normalized.name);
    localStorage.setItem("userName", normalized.name);
    localStorage.setItem("fullName", normalized.name);
  }
  window.dispatchEvent(new Event("auth-change"));
}

export function getAuth(): AuthUser | null {
  if (typeof window === "undefined") return null;
  const fromSession = parseAuthJson(sessionStorage.getItem(AUTH_STORAGE_KEY));
  if (fromSession) return fromSession;

  const fromLocal = parseAuthJson(localStorage.getItem(AUTH_STORAGE_KEY));
  if (fromLocal) {
    sessionStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(fromLocal));
    return fromLocal;
  }
  return null;
}

export function clearAuth(): void {
  if (typeof window === "undefined") return;
  sessionStorage.removeItem(AUTH_STORAGE_KEY);
  localStorage.removeItem(AUTH_STORAGE_KEY);
  sessionStorage.removeItem("userName");
  sessionStorage.removeItem("fullName");
  localStorage.removeItem("userName");
  localStorage.removeItem("fullName");
  window.dispatchEvent(new Event("auth-change"));
}

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const auth = getAuth();
  const isFormData =
    typeof FormData !== "undefined" && options.body instanceof FormData;

  const headers: Record<string, string> = {
    ...(isFormData ? {} : { "Content-Type": "application/json" }),
    ...(options.headers as Record<string, string> | undefined),
  };

  if (auth?.token && !headers.Authorization) {
    headers.Authorization = `Bearer ${auth.token}`;
  }

  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const response = await fetch(`${API_BASE_URL}${normalizedPath}`, {
    ...options,
    headers,
  });

  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!response.ok) {
    const obj =
      typeof data === "object" && data !== null
        ? (data as Record<string, unknown>)
        : null;
    const message =
      (typeof obj?.message === "string" && obj.message) ||
      (typeof obj?.error === "string" && obj.error) ||
      (typeof data === "string" && data) ||
      `Request failed with status ${response.status}`;
    throw new Error(message);
  }

  return data as T;
}