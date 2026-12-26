// Workspace session issuance.
// POST /api/billing/session -> { workspace_id, ... } + Set-Cookie
// (signed, HttpOnly). The workspace id is generated server-side; a
// client-supplied workspace id is rejected, never adopted, so a
// session for someone else's workspace cannot be minted by naming
// it. With a valid cookie already present the same workspace is
// kept and the cookie refreshed. No database row is created and no
// plan is set — this only binds this browser to a workspace for the
// plan/checkout/portal routes. It is not a sign-in account; real
// accounts are still required before public live charging.

import { NextResponse } from "next/server";
import { readJsonBodyCapped } from "@/lib/http-guard";
import { checkRateLimit } from "@/lib/rate-limit";
import { isBillingLive } from "@/lib/billing";
import {
  isWorkspaceSessionConfigured,
  newWorkspaceId,
  readWorkspaceSession,
  workspaceSessionCookie,
  workspaceSessionNotConfiguredResponse,
} from "@/lib/workspace-session";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const limited = checkRateLimit(req, "mutate");
  if (limited) return limited;
  const parsedBody = await readJsonBodyCapped(req);
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.body as {
    workspace_id?: unknown;
    workspaceId?: unknown;
    workspace?: unknown;
  } | null;
  const claimed =
    typeof body?.workspace_id === "string"
      ? body.workspace_id
      : typeof body?.workspaceId === "string"
        ? body.workspaceId
        : typeof body?.workspace === "string"
          ? body.workspace
          : null;
  const existing = readWorkspaceSession(req);
  if (claimed && claimed !== existing?.workspaceId) {
    return NextResponse.json(
      {
        error: "workspace_claim_not_allowed",
        message:
          "Workspace ids are issued by the server into a signed " +
          "browser session; a workspace cannot be claimed by naming " +
          "its id. Nothing was read or changed.",
      },
      { status: 400 },
    );
  }
  if (!isWorkspaceSessionConfigured()) {
    return workspaceSessionNotConfiguredResponse();
  }
  const workspaceId = existing?.workspaceId ?? newWorkspaceId();
  const cookie = workspaceSessionCookie(workspaceId, req);
  if (!cookie) return workspaceSessionNotConfiguredResponse();
  const res = NextResponse.json({
    workspace_id: workspaceId,
    identity_bound: true,
    identity: "signed HttpOnly workspace-session cookie",
    billing_live: isBillingLive(),
    note:
      "This browser session is not a sign-in account yet; real " +
      "accounts are still required before public live charging. " +
      "Clearing cookies loses this workspace.",
  });
  res.headers.append("Set-Cookie", cookie);
  return res;
}
