// TEMPORARY read-only diagnostic (pilot-chain-integrity-check branch).
// Counts only — no row content, no hashes beyond 12-char prefixes of
// forked prev_hash values. Token-gated by SHA-256 of a one-time token
// held by the operator; remove this route after the hosted check.
import { createHash, timingSafeEqual } from "node:crypto";
import { sql } from "@vercel/postgres";
import {
  CHAIN_TABLES,
  chainCountsSql,
  chainForksSql,
  chainOrphansSql,
  verdictFor,
} from "@/lib/chain-integrity";

export const dynamic = "force-dynamic";

const TOKEN_SHA256 =
  "9811693aa86069a71fda20f70a188c7f767c8bb0970b3da7eb089daa6636bbce";

function authorized(req: Request): boolean {
  const token = req.headers.get("x-diag-token") ?? "";
  const digest = createHash("sha256").update(token).digest();
  const expected = Buffer.from(TOKEN_SHA256, "hex");
  return digest.length === expected.length && timingSafeEqual(digest, expected);
}

export async function GET(req: Request) {
  if (!authorized(req)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const out = [];
  for (const table of CHAIN_TABLES) {
    const exists = await sql`SELECT to_regclass(${"public." + table}) AS r`;
    if (!exists.rows[0]?.r) {
      out.push({ table, missing: true });
      continue;
    }
    const counts = (await sql.query(chainCountsSql(table))).rows[0];
    const forks = (await sql.query(chainForksSql(table))).rows;
    const orphans = (await sql.query(chainOrphansSql(table))).rows[0];
    out.push({
      ...verdictFor(table, counts, forks, Number(orphans.c)),
      distinctPrev: counts.distinct_prev,
      distinctEvent: counts.distinct_event,
      forks,
    });
  }
  return Response.json({ checkedAt: new Date().toISOString(), chains: out });
}
