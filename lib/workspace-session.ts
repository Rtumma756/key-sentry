// Signed HttpOnly workspace-session cookie (Dec 26, 2026 plan-read
// scoping fix, Preview only).
//
// Before this, GET /api/billing/plan?workspace=ws_<uuid> returned the
// stored plan for ANY well-formed workspace id supplied by the
// caller — the browser-held id was a bare capability in the query
// string. Now the workspace is derived ONLY from a server-issued,
// HMAC-signed, HttpOnly cookie:
//
//   * POST /api/billing/session issues the cookie. The workspace id
//     is generated server-side (ws_<uuid>); a client-supplied
//     workspace id is never adopted, so nobody can mint a session
//     for someone else's workspace by naming it.
//   * Plan / checkout / portal derive the workspace from the cookie
//     only. No cookie, a tampered cookie, or an expired cookie ->
//     401. A query/body workspace that disagrees with the cookie ->
//     403 cross-workspace. A matching or absent claim is fine.
//   * This is still NOT a sign-in account: possession of the cookie
//     is the identity, clearing cookies loses the workspace, and
//     real accounts are still required before public live charging.
//
// Signing key: KEYSENTRY_WORKSPACE_SESSION_SECRET (>= 32 chars) is
// the dedicated secret and is required before live billing. Until it
// is set in an environment, the key is derived (domain-separated
// HMAC, never raw use) from an existing high-entropy server-only
// secret already present there, so Preview can verify the flow
// without a new env var. Rotating that fallback secret invalidates
// existing sessions (a fresh workspace is issued next visit). With
// no usable secret material at all, issuance/verification fail
// closed (503) — the free layer is unaffected. Human passphrases
// (VAULT_ADMIN_PASS) are deliberately NOT used: a cookie signature
// must never become an offline brute-force oracle for a passphrase.
//
// Server-only: imports node:crypto. Never import from client code.

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

/** Same shape as isCustomerWorkspaceId in lib/billing.ts (kept in
 * sync by tests/workspace-session.test.mjs). Duplicated here so
 * this module stays importable by plain-node tests, like
 * lib/http-guard.ts and lib/rate-limit.ts. */
const CUSTOMER_WORKSPACE_RE = /^ws_[A-Za-z0-9_-]{16,80}$/;
function isCustomerWorkspaceId(value: unknown): value is string {
  return typeof value === "string" && CUSTOMER_WORKSPACE_RE.test(value);
}

export const WORKSPACE_SESSION_COOKIE = "keysentry_workspace_session";
export const WORKSPACE_SESSION_MAX_AGE_SECONDS = 180 * 24 * 60 * 60;

const SESSION_VERSION = "v1";
const KEY_DERIVATION_LABEL = "keysentry:workspace-session:signing-key:v1";

/** Env vars whose values may seed the signing key, in order. The
 * dedicated secret must be >= 32 chars; fallbacks >= 16. Values are
 * never logged, returned, or used raw — only as HMAC key material
 * for the domain-separated derivation below. */
const DEDICATED_SECRET_ENV = "KEYSENTRY_WORKSPACE_SESSION_SECRET";
const FALLBACK_SECRET_ENVS = [
  "VAULT_ENCRYPTION_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "CRON_SECRET",
  "GEMINI_API_KEY",
] as const;

function signingKey(): Buffer | null {
  const dedicated = process.env[DEDICATED_SECRET_ENV]?.trim();
  if (dedicated) {
    // A dedicated secret that is too short fails closed instead of
    // silently falling back — the operator meant to configure it.
    if (dedicated.length < 32) return null;
    return createHmac("sha256", dedicated)
      .update(KEY_DERIVATION_LABEL, "utf8")
      .digest();
  }
  for (const name of FALLBACK_SECRET_ENVS) {
    const value = process.env[name]?.trim();
    if (value && value.length >= 16) {
      return createHmac("sha256", value)
        .update(KEY_DERIVATION_LABEL, "utf8")
        .digest();
    }
  }
  return null;
}

/** True when a session cookie can be issued/verified in this
 * environment. Reveals nothing about which secret is present. */
export function isWorkspaceSessionConfigured(): boolean {
  return signingKey() !== null;
}

/** True only when the DEDICATED session secret is set and long
 * enough (>= 32 chars). A fallback-derived signing key (above) is
 * enough to issue/verify cookies for Preview and dry-run billing,
 * but live billing is code-gated on this: rotating an unrelated
 * fallback secret must never silently invalidate — or be the only
 * thing protecting — the identity a real charge is bound to.
 * Reveals nothing about the secret's value. */
export function hasDedicatedWorkspaceSessionSecret(): boolean {
  const dedicated = process.env[DEDICATED_SECRET_ENV]?.trim();
  return Boolean(dedicated && dedicated.length >= 32);
}

/** A fresh server-generated per-customer workspace id. */
export function newWorkspaceId(): string {
  return `ws_${randomUUID()}`;
}

function sign(payload: string, key: Buffer): string {
  return createHmac("sha256", key)
    .update(payload, "utf8")
    .digest("base64url");
}

function isSecureRequest(req?: Request): boolean {
  if (!req) return true;
  const forwarded = req.headers.get("x-forwarded-proto");
  if (forwarded) return forwarded.split(",")[0]?.trim() === "https";
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return true;
  }
}

/**
 * Set-Cookie header value binding `workspaceId` into a signed,
 * HttpOnly session cookie, or null when no signing secret is
 * configured (fail closed). Secure is set on https requests (every
 * deployed environment); plain-http local dev omits it so the
 * cookie still works there.
 */
export function workspaceSessionCookie(
  workspaceId: string,
  req?: Request,
  nowMs: number = Date.now(),
): string | null {
  if (!isCustomerWorkspaceId(workspaceId)) return null;
  const key = signingKey();
  if (!key) return null;
  const expiresAt = Math.floor(nowMs / 1000) + WORKSPACE_SESSION_MAX_AGE_SECONDS;
  const payload = `${SESSION_VERSION}.${workspaceId}.${expiresAt}`;
  const value = `${payload}.${sign(payload, key)}`;
  const attrs = [
    `${WORKSPACE_SESSION_COOKIE}=${value}`,
    "Path=/",
    `Max-Age=${WORKSPACE_SESSION_MAX_AGE_SECONDS}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (isSecureRequest(req)) attrs.push("Secure");
  return attrs.join("; ");
}

export interface WorkspaceSession {
  workspaceId: string;
  expiresAt: number;
}

function cookieValue(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) {
      return part.slice(eq + 1).trim();
    }
  }
  return null;
}

/**
 * The verified workspace session on a request, or null when the
 * cookie is absent, malformed, tampered with, expired, or cannot be
 * verified (no signing secret configured). Never throws.
 */
export function readWorkspaceSession(
  req: Request,
  nowMs: number = Date.now(),
): WorkspaceSession | null {
  const raw = cookieValue(req, WORKSPACE_SESSION_COOKIE);
  if (!raw) return null;
  const key = signingKey();
  if (!key) return null;
  const parts = raw.split(".");
  if (parts.length !== 4) return null;
  const [version, workspaceId, expiresRaw, signature] = parts;
  if (version !== SESSION_VERSION) return null;
  if (!isCustomerWorkspaceId(workspaceId)) return null;
  const expiresAt = Number.parseInt(expiresRaw, 10);
  if (!Number.isFinite(expiresAt) || expiresAt * 1000 <= nowMs) return null;
  const expected = sign(`${version}.${workspaceId}.${expiresRaw}`, key);
  const a = Buffer.from(signature, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return { workspaceId, expiresAt };
}

function jsonError(
  status: number,
  error: string,
  message: string,
  extra: Record<string, unknown> = {},
): Response {
  return new Response(JSON.stringify({ error, message, ...extra }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export const WORKSPACE_SESSION_REQUIRED_MESSAGE =
  "This needs your workspace session first. Reload the pricing page " +
  "(it starts a signed workspace session in this browser) and try " +
  "again — no charge was made and no plan was read. This browser " +
  "session is not a sign-in yet; real accounts are still required " +
  "before public live charging.";

export function workspaceSessionRequiredResponse(): Response {
  return jsonError(
    401,
    "workspace_session_required",
    WORKSPACE_SESSION_REQUIRED_MESSAGE,
  );
}

export function crossWorkspaceResponse(): Response {
  return jsonError(
    403,
    "cross_workspace_forbidden",
    "That workspace does not match this browser's workspace " +
      "session, so nothing was read or changed. A workspace plan " +
      "can only be read by the browser session it was issued to.",
  );
}

export function workspaceSessionNotConfiguredResponse(): Response {
  return jsonError(
    503,
    "workspace_session_not_configured",
    "Workspace sessions are not configured in this environment " +
      "(set KEYSENTRY_WORKSPACE_SESSION_SECRET, 32+ characters, " +
      "then redeploy). The free layer is unaffected — no charge " +
      "was made and no plan was read.",
    { free_layer_unaffected: true },
  );
}

export type WorkspaceAuthorization =
  | { ok: true; workspaceId: string }
  | { ok: false; response: Response };

/**
 * Authorize a billing request against the workspace-session cookie.
 * `claimedWorkspaceId` is whatever workspace the caller named in the
 * query string or body (null/undefined when they named none): it is
 * NEVER trusted as identity — it only has to agree with the cookie.
 *   * no/invalid/tampered/expired cookie -> 401
 *   * cookie present but unverifiable (no secret) -> 503
 *   * claim disagrees with the cookie -> 403 cross-workspace
 *   * otherwise the cookie's workspace is the identity.
 */
export function authorizeWorkspaceRequest(
  req: Request,
  claimedWorkspaceId?: string | null,
  nowMs: number = Date.now(),
): WorkspaceAuthorization {
  const hasCookie = cookieValue(req, WORKSPACE_SESSION_COOKIE) !== null;
  const session = readWorkspaceSession(req, nowMs);
  if (!session) {
    if (hasCookie && !isWorkspaceSessionConfigured()) {
      return { ok: false, response: workspaceSessionNotConfiguredResponse() };
    }
    return { ok: false, response: workspaceSessionRequiredResponse() };
  }
  if (
    claimedWorkspaceId !== null &&
    claimedWorkspaceId !== undefined &&
    claimedWorkspaceId !== "" &&
    claimedWorkspaceId !== session.workspaceId
  ) {
    return { ok: false, response: crossWorkspaceResponse() };
  }
  return { ok: true, workspaceId: session.workspaceId };
}
