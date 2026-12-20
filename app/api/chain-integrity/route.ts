// TEMPORARY one-time diagnostic + approved DDL executor (Option A,
// approved Dec 20, 2026; DDL-APPROVAL-PACKET-2026-12-20.md).
// Token-gated by SHA-256 of a one-time token held by the operator
// (token never committed). Counts/identity/catalog only — no row
// content. Remove this route immediately after use.
//
// Modes:
//  GET  ?mode=check          read-only identity/counts/forks/orphans/catalog
//  POST ?mode=execute-ddl    re-runs the full gate in-request, then ONLY if
//                            clean runs the single approved DDL statement,
//                            then verifies pg_index. On build failure with
//                            indisvalid=false, drops the invalid index
//                            concurrently per packet recovery.
//  POST ?mode=drop-invalid   recovery only: drops the index concurrently
//                            ONLY if verification shows indisvalid=false;
//                            refuses to touch a valid index.
import { createHash, timingSafeEqual } from "node:crypto";
import { createClient } from "@vercel/postgres";
import {
  chainCountsSql,
  chainForksSql,
  chainOrphansSql,
  dropInvalidPrevHashIndexSql,
  indexVerificationOk,
  indexVerificationSql,
  uniquePrevHashIndexSql,
  verdictFor,
} from "@/lib/chain-integrity";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const TOKEN_SHA256 =
  "5455e42ba78580c0122cc8b82718d6a57900b9abfcf1dd6e99a47b1ddefb8dd3";

function authorized(req: Request): boolean {
  const token = req.headers.get("x-diag-token") ?? "";
  const digest = createHash("sha256").update(token).digest();
  const expected = Buffer.from(TOKEN_SHA256, "hex");
  return digest.length === expected.length && timingSafeEqual(digest, expected);
}

function fingerprint(value: string | undefined): string | null {
  if (!value) return null;
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

type Client = ReturnType<typeof createClient>;

async function collect(client: Client) {
  const identity = (
    await client.query(
      `SELECT current_database() AS db, current_schema() AS schema,
              to_regclass('vault_audit')::text AS vault_audit,
              to_regclass('audit_events')::text AS audit_events`,
    )
  ).rows[0];
  const countsRow = (await client.query(chainCountsSql("vault_audit"))).rows[0];
  const forks = (await client.query(chainForksSql("vault_audit"))).rows;
  const orphans = Number(
    (await client.query(chainOrphansSql("vault_audit"))).rows[0].c,
  );
  const indexRows = (await client.query(indexVerificationSql("vault_audit")))
    .rows;
  const counts = {
    total: countsRow.total,
    chained: countsRow.chained,
    unchained: countsRow.unchained,
    distinctPrev: countsRow.distinct_prev,
    distinctEvent: countsRow.distinct_event,
    nullPrev: countsRow.null_prev,
    nullEvent: countsRow.null_event,
    emptyEvent: countsRow.empty_event,
    genesisRows: countsRow.genesis_rows,
  };
  const verdict = verdictFor(
    "vault_audit",
    counts,
    forks.map((f: { c: number }) => ({ c: f.c })),
    orphans,
  );
  // Identity evidence from inside the DB + env fingerprints (hash only).
  const pooledHost = process.env.POSTGRES_HOST ?? "";
  const directUrl = process.env.POSTGRES_URL_NON_POOLING ?? "";
  let directHostMatchesPooledFamily = false;
  try {
    const directHost = new URL(directUrl).hostname;
    directHostMatchesPooledFamily =
      directHost === pooledHost ||
      directHost.replace("-pooler", "") === pooledHost.replace("-pooler", "");
  } catch {
    directHostMatchesPooledFamily = false;
  }
  const identityOk =
    typeof identity.db === "string" &&
    identity.db.length > 0 &&
    identity.vault_audit !== null &&
    fingerprint(process.env.POSTGRES_HOST) !== null &&
    fingerprint(process.env.POSTGRES_NEON_PROJECT_ID) !== null &&
    directHostMatchesPooledFamily;
  const gate = {
    indexReady: verdict.indexReady,
    indexAbsent: indexRows.length === 0,
    auditEventsAbsent: identity.audit_events === null,
    identityOk,
    clean:
      verdict.indexReady &&
      indexRows.length === 0 &&
      identity.audit_events === null &&
      identityOk,
  };
  return {
    checkedAt: new Date().toISOString(),
    identity: {
      db: identity.db,
      schema: identity.schema,
      vaultAuditRegclass: identity.vault_audit,
      auditEventsRegclass: identity.audit_events,
      hostFingerprint: fingerprint(process.env.POSTGRES_HOST),
      neonProjectFingerprint: fingerprint(
        process.env.POSTGRES_NEON_PROJECT_ID,
      ),
      directHostMatchesPooledFamily,
      hasNonPoolingUrl: Boolean(process.env.POSTGRES_URL_NON_POOLING),
    },
    counts,
    forks,
    orphans,
    verdict,
    indexRows,
    indexVerificationOk:
      indexRows.length === 1 &&
      indexVerificationOk("vault_audit", indexRows[0]),
    gate,
  };
}

async function withClient<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const connectionString = process.env.POSTGRES_URL_NON_POOLING;
  if (!connectionString) {
    throw new Error("POSTGRES_URL_NON_POOLING not set — fail closed");
  }
  const client = createClient({ connectionString });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

export async function GET(req: Request) {
  if (!authorized(req)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const mode = new URL(req.url).searchParams.get("mode") ?? "check";
  if (mode !== "check") {
    return Response.json({ error: "unknown mode" }, { status: 400 });
  }
  try {
    const result = await withClient((client) => collect(client));
    return Response.json(result);
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "check failed" },
      { status: 500 },
    );
  }
}

export async function POST(req: Request) {
  if (!authorized(req)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const mode = new URL(req.url).searchParams.get("mode") ?? "";
  try {
    if (mode === "execute-ddl") {
      const result = await withClient(async (client) => {
        const before = await collect(client);
        if (!before.gate.clean) {
          return { status: 409, body: { executed: false, before } };
        }
        const ddl = uniquePrevHashIndexSql("vault_audit");
        try {
          await client.query(ddl);
        } catch (err) {
          // Packet recovery: verify indisvalid=false, then drop
          // concurrently. Never drop a valid index.
          const afterError = await collect(client);
          let droppedInvalid = false;
          if (
            afterError.indexRows.length === 1 &&
            afterError.indexRows[0].indisvalid === false
          ) {
            await client.query(dropInvalidPrevHashIndexSql("vault_audit"));
            droppedInvalid = true;
          }
          const finalState = await collect(client);
          return {
            status: 500,
            body: {
              executed: false,
              ddlError: err instanceof Error ? err.message : "DDL failed",
              droppedInvalid,
              before,
              afterError,
              finalState,
            },
          };
        }
        const after = await collect(client);
        return {
          status: after.indexVerificationOk ? 200 : 500,
          body: { executed: true, ddl, before, after },
        };
      });
      return Response.json(result.body, { status: result.status });
    }
    if (mode === "drop-invalid") {
      const result = await withClient(async (client) => {
        const before = await collect(client);
        if (
          before.indexRows.length !== 1 ||
          before.indexRows[0].indisvalid !== false
        ) {
          return {
            status: 409,
            body: { dropped: false, reason: "no invalid index present", before },
          };
        }
        await client.query(dropInvalidPrevHashIndexSql("vault_audit"));
        const after = await collect(client);
        return { status: 200, body: { dropped: true, before, after } };
      });
      return Response.json(result.body, { status: result.status });
    }
    return Response.json({ error: "unknown mode" }, { status: 400 });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "failed" },
      { status: 500 },
    );
  }
}
