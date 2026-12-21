// Shared HTTP guards for mutating API routes (Dec 21, 2026 audit fix).
//
// 1. CSRF / cross-site guard: a browser request that carries an Origin
//    (or Sec-Fetch-Site: cross-site) from another site is refused.
//    Requests with no Origin at all (curl, server-to-server, the
//    Stripe webhook and cron — which do not use this guard) pass:
//    they are not browser CSRF vectors, and admin routes still need
//    the passphrase in the body/header.
// 2. Body caps: JSON bodies are read with a hard byte cap so an
//    unbounded payload cannot be buffered into memory. Oversized
//    bodies answer 413; malformed JSON answers 400 (callers that
//    previously treated a bad body as null keep that shape via the
//    `fallback` option).
//
// Imports nothing (global Response/Request only) and uses only
// erasable TypeScript syntax, so plain-node unit tests can load it
// directly, like lib/rate-limit.ts.

export const DEFAULT_JSON_BODY_CAP_BYTES = 64 * 1024;
/** Vault store carries one key value plus labels — still small. */
export const VAULT_JSON_BODY_CAP_BYTES = 16 * 1024;
/** Genie TTS carries one spoken-answer text. */
export const GENIE_TTS_BODY_CAP_BYTES = 32 * 1024;

function jsonError(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * True when the request is same-origin or carries no browser origin
 * signal at all. False only on positive evidence of a cross-site
 * browser request: a mismatched Origin, or Sec-Fetch-Site: cross-site.
 */
export function isSameOriginRequest(req: Request): boolean {
  const fetchSite = req.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite.toLowerCase() === "cross-site") return false;
  const origin = req.headers.get("origin");
  if (!origin) return true;
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }
  const host = req.headers.get("host") ?? new URL(req.url).host;
  return originHost === host;
}

/** 403 response for a cross-site mutating request, else null. */
export function crossSiteResponse(req: Request): Response | null {
  if (isSameOriginRequest(req)) return null;
  return jsonError(403, "Cross-site requests are not allowed.");
}

export type JsonBodyResult =
  | { ok: true; body: unknown }
  | { ok: false; response: Response };

/**
 * Read and parse a JSON body under a hard byte cap. The declared
 * Content-Length is checked first; the actual bytes are then counted
 * while streaming, so a lying or absent length cannot bypass the cap.
 * An empty body parses as null (several routes accept no body).
 */
export async function readJsonBodyCapped(
  req: Request,
  maxBytes: number = DEFAULT_JSON_BODY_CAP_BYTES,
): Promise<JsonBodyResult> {
  // Every JSON-body route here is a mutating browser route, so the
  // cross-site (CSRF) guard rides along with the body cap.
  const crossSite = crossSiteResponse(req);
  if (crossSite) return { ok: false, response: crossSite };
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    return {
      ok: false,
      response: jsonError(413, "Request body too large."),
    };
  }
  let text: string;
  try {
    if (!req.body) {
      text = await req.text();
      if (new TextEncoder().encode(text).length > maxBytes) {
        return {
          ok: false,
          response: jsonError(413, "Request body too large."),
        };
      }
    } else {
      const reader = req.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return {
            ok: false,
            response: jsonError(413, "Request body too large."),
          };
        }
        chunks.push(value);
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      text = new TextDecoder().decode(merged);
    }
  } catch {
    return { ok: false, response: jsonError(400, "Unreadable request body.") };
  }
  if (!text.trim()) return { ok: true, body: null };
  try {
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, response: jsonError(400, "Request body must be JSON.") };
  }
}

/** Read a raw text body under a hard byte cap (Stripe webhook). */
export async function readTextBodyCapped(
  req: Request,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; response: Response }> {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, response: jsonError(413, "Request body too large.") };
  }
  const text = await req.text();
  if (new TextEncoder().encode(text).length > maxBytes) {
    return { ok: false, response: jsonError(413, "Request body too large.") };
  }
  return { ok: true, text };
}
