// Chain-integrity checks + unique prev_hash index proposal.
// Pins: partial index (legacy '' rows excluded, genesis included),
// CONCURRENTLY without IF NOT EXISTS (invalid-index trap), pg_index
// verification, fork/orphan/null/empty/genesis SQL, verdict gating
// (index only when duplicate-prev absence is established), fail-closed
// verdict inputs, and index-ready wording (duplicate-prev absence
// only — never chain validity/adjacency).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "lib/chain-integrity.ts"), "utf8");

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`ok ${passed} - ${name}`);
}

check("index DDL is partial unique + CONCURRENTLY for both tables", () => {
  assert.match(src, /CREATE UNIQUE INDEX CONCURRENTLY \$\{table\}_prev_hash_uidx/);
  assert.match(src, /ON \$\{table\} \(prev_hash\) WHERE prev_hash <> ''/);
  assert.match(src, /CHAIN_TABLES = \["vault_audit", "audit_events"\]/);
});

check("DDL helper has no IF NOT EXISTS trap; drop-recovery helper exists", () => {
  // A failed CONCURRENTLY build leaves an INVALID index; IF NOT EXISTS
  // would silently skip the retry. The create must fail loudly instead.
  assert.doesNotMatch(src, /CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS/);
  assert.match(src, /DROP INDEX CONCURRENTLY IF EXISTS \$\{table\}_prev_hash_uidx/);
});

check("index verification SQL checks pg_index validity/uniqueness/predicate", () => {
  assert.match(src, /FROM pg_index i/);
  assert.match(src, /i\.indisvalid, i\.indisready, i\.indisunique/);
  assert.match(src, /pg_get_expr\(i\.indpred, i\.indrelid\) AS predicate/);
  assert.match(src, /pg_get_indexdef\(c\.oid\)/);
});

check("fork SQL groups duplicate prev_hash, truncates hash output", () => {
  assert.match(src, /GROUP BY prev_hash HAVING count\(\*\) > 1/);
  assert.match(src, /left\(prev_hash, 12\)/);
});

check("orphan SQL excludes genesis and empty prev", () => {
  assert.match(src, /repeat\('0', 64\)/);
  assert.match(src, /NOT EXISTS/);
});

check("counts SQL covers null prev/event, empty event, genesis", () => {
  assert.match(src, /prev_hash IS NULL\)::int AS null_prev/);
  assert.match(src, /event_hash IS NULL\)::int AS null_event/);
  assert.match(src, /event_hash = ''\)::int AS empty_event/);
  assert.match(src, /AS genesis_rows/);
});

check("verdict blocks index on fork / unchained / orphan", () => {
  assert.match(src, /FORKED: duplicate prev_hash/);
  assert.match(src, /unchained legacy rows remain/);
  assert.match(src, /orphan prev_hash rows/);
});

check("no DDL is executed by this module", () => {
  assert.doesNotMatch(src, /sql`|sql\.query|@vercel\/postgres/);
});

console.log(`\nchain-integrity: ${passed} checks passed`);

// Executed verdict/SQL tests (not regex-only).
const {
  verdictFor,
  chainCountsSql,
  chainForksSql,
  chainOrphansSql,
  uniquePrevHashIndexSql,
  indexVerificationSql,
  dropInvalidPrevHashIndexSql,
  indexVerificationOk,
} = await import("../lib/chain-integrity.ts");
const clean = {
  total: 3, chained: 3, unchained: 0, distinctPrev: 3, distinctEvent: 3,
  nullPrev: 0, nullEvent: 0, emptyEvent: 0, genesisRows: 1,
};
check("verdict: clean reconciled counts index-ready", () => {
  assert.equal(verdictFor("vault_audit", clean, [], 0).indexReady, true);
});
check("verdict: empty table index-ready (duplicate-prev absence only)", () => {
  const v = verdictFor("audit_events",
    { total: 0, chained: 0, unchained: 0, distinctPrev: 0, distinctEvent: 0, nullPrev: 0, nullEvent: 0, emptyEvent: 0, genesisRows: 0 },
    [], 0);
  assert.equal(v.indexReady, true);
});
check("verdict: cycle/no-genesis blocked", () => {
  assert.equal(verdictFor("vault_audit", { ...clean, genesisRows: 0 }, [], 0).indexReady, false);
});
check("verdict: NULL prev + reconciliation blocked", () => {
  assert.equal(verdictFor("vault_audit", { ...clean, total: 3, chained: 2, distinctPrev: 2, distinctEvent: 2, nullPrev: 1 }, [], 0).indexReady, false);
});
check("verdict: NULL/empty event_hash blocked", () => {
  assert.equal(verdictFor("vault_audit", { ...clean, nullEvent: 1 }, [], 0).indexReady, false);
  assert.equal(verdictFor("vault_audit", { ...clean, emptyEvent: 1 }, [], 0).indexReady, false);
  assert.match(verdictFor("vault_audit", { ...clean, emptyEvent: 1 }, [], 0).reason, /empty event_hash/);
});
check("verdict: duplicate event_hash blocked", () => {
  assert.equal(verdictFor("vault_audit", { ...clean, distinctEvent: 2 }, [], 0).indexReady, false);
});
check("verdict: fork group blocked with forkRows summed", () => {
  const v = verdictFor("vault_audit", clean, [{ c: 2 }, { c: 3 }], 0);
  assert.equal(v.indexReady, false);
  assert.equal(v.forkGroups, 2);
  assert.equal(v.forkRows, 5);
});
check("verdict: orphan count exceeding chained is inconsistent, blocked", () => {
  assert.equal(verdictFor("vault_audit", clean, [], 4).indexReady, false);
});

// Fail-closed inputs: NaN / negative / non-integer / non-finite /
// mistyped / missing values in ANY count, fork, or orphan input must
// never produce indexReady (NaN comparisons otherwise lie silently).
check("verdict: NaN/negative/fractional/infinite counts fail closed", () => {
  const badValues = [NaN, Infinity, -Infinity, -1, 1.5, "3", null, undefined, true];
  for (const field of Object.keys(clean)) {
    for (const bad of badValues) {
      const v = verdictFor("vault_audit", { ...clean, [field]: bad }, [], 0);
      assert.equal(v.indexReady, false, `${field}=${String(bad)} must block`);
      assert.match(v.reason, /invalid input.*fail closed/);
      assert.match(v.reason, new RegExp(`counts\\.${field}`));
    }
  }
});
check("verdict: stale diagnostic shape (missing null/empty event) fails closed", () => {
  const stale = { total: 3, chained: 3, unchained: 0, distinctPrev: 3, distinctEvent: 3, nullPrev: 0, genesisRows: 1 };
  const v = verdictFor("vault_audit", stale, [], 0);
  assert.equal(v.indexReady, false);
  assert.match(v.reason, /counts\.nullEvent/);
  assert.match(v.reason, /counts\.emptyEvent/);
});
check("verdict: malformed counts object fails closed, does not throw", () => {
  for (const bad of [null, undefined, 42, "clean", []]) {
    assert.equal(verdictFor("vault_audit", bad, [], 0).indexReady, false);
  }
});
check("verdict: NaN/negative/fractional/infinite orphanPrev fails closed", () => {
  for (const bad of [NaN, Infinity, -Infinity, -1, 0.5, "0", null, undefined]) {
    const v = verdictFor("vault_audit", clean, [], bad);
    assert.equal(v.indexReady, false, `orphanPrev=${String(bad)} must block`);
    assert.match(v.reason, /invalid input.*orphanPrev/);
  }
});
check("verdict: malformed forks fail closed", () => {
  const badForks = [
    null, undefined, "none", 0,
    [{ c: NaN }], [{ c: Infinity }], [{ c: -2 }], [{ c: 2.5 }],
    [{ c: 1 }], [{ c: 0 }], [{}], [null], [{ c: "2" }],
  ];
  for (const bad of badForks) {
    const v = verdictFor("vault_audit", clean, bad, 0);
    assert.equal(v.indexReady, false, `forks=${JSON.stringify(bad)} must block`);
    assert.match(v.reason, /invalid input.*fail closed/);
  }
});

// Disconnected cycle: a genesis chain (2 rows) plus a separate cycle
// component (3 rows pointing at each other) reconciles in every count
// — distinct prev/event = chained, one genesis, zero orphans/forks.
// Counts cannot exclude it, so the verdict may say index-ready
// (duplicate-prev absence) but must never claim chain validity.
check("verdict: disconnected cycle wording pinned (index-ready != valid chain)", () => {
  const cycleAlongsideGenesis = {
    total: 5, chained: 5, unchained: 0, distinctPrev: 5, distinctEvent: 5,
    nullPrev: 0, nullEvent: 0, emptyEvent: 0, genesisRows: 1,
  };
  const v = verdictFor("vault_audit", cycleAlongsideGenesis, [], 0);
  assert.equal(v.indexReady, true); // index creation itself is safe
  assert.match(v.reason, /index-ready = duplicate-prev absence only, not chain validity\/adjacency/);
  assert.match(v.reason, /does NOT prove chain validity, adjacency, connectivity, or hash recomputation/);
  assert.match(v.reason, /cannot exclude a disconnected cycle component alongside the genesis chain/);
});
check("verdict: blocked reason also carries the index-ready scope", () => {
  const v = verdictFor("vault_audit", { ...clean, genesisRows: 0 }, [], 0);
  assert.match(v.reason, /not index-ready \(index-ready = duplicate-prev absence only, not chain validity\/adjacency\)/);
});

check("runtime allowlist rejects crafted table on every helper", () => {
  for (const fn of [chainCountsSql, chainForksSql, chainOrphansSql,
    uniquePrevHashIndexSql, indexVerificationSql, dropInvalidPrevHashIndexSql]) {
    assert.throws(() => fn("vault_audit; DROP TABLE x"), /not a chain table/);
  }
  assert.throws(() => indexVerificationOk("x", {}), /not a chain table/);
});
check("executed DDL/verification SQL strings are exact", () => {
  assert.equal(
    uniquePrevHashIndexSql("vault_audit"),
    "CREATE UNIQUE INDEX CONCURRENTLY vault_audit_prev_hash_uidx\n    ON vault_audit (prev_hash) WHERE prev_hash <> ''",
  );
  assert.doesNotMatch(uniquePrevHashIndexSql("audit_events"), /IF NOT EXISTS/);
  assert.equal(
    dropInvalidPrevHashIndexSql("vault_audit"),
    "DROP INDEX CONCURRENTLY IF EXISTS vault_audit_prev_hash_uidx",
  );
  const verify = indexVerificationSql("audit_events");
  assert.match(verify, /indisvalid/);
  assert.match(verify, /indisunique/);
  assert.match(verify, /audit_events_prev_hash_uidx/);
});
check("indexVerificationOk: only valid+unique+right predicate/column passes", () => {
  const good = {
    index_name: "vault_audit_prev_hash_uidx",
    indisvalid: true, indisready: true, indisunique: true,
    indnatts: 1, indnkeyatts: 1,
    predicate: "(prev_hash <> ''::text)", index_columns: "prev_hash",
  };
  assert.equal(indexVerificationOk("vault_audit", good), true);
  // The IF NOT EXISTS trap state: present but invalid.
  assert.equal(indexVerificationOk("vault_audit", { ...good, indisvalid: false }), false);
  assert.equal(indexVerificationOk("vault_audit", { ...good, indisready: false }), false);
  assert.equal(indexVerificationOk("vault_audit", { ...good, indisunique: false }), false);
  assert.equal(indexVerificationOk("vault_audit", { ...good, predicate: null }), false);
  assert.equal(indexVerificationOk("vault_audit", { ...good, predicate: "(prev_hash <> 'x'::text)" }), false);
  // Narrowed-predicate impostors contain `prev_hash <> ''` yet protect
  // nothing (fork inserts proven to succeed under AND-false locally).
  for (const p of [
    "((prev_hash <> ''::text) AND false)",
    "(prev_hash <> ''::text AND prev_hash <> 'abc'::text)",
    "(prev_hash <> ''::text AND length(prev_hash) > 10)",
    "((prev_hash <> ''::text) OR (event_hash <> ''::text))",
  ]) {
    assert.equal(indexVerificationOk("vault_audit", { ...good, predicate: p }), false, p);
  }
  // Expression/composite key: index_columns still reads "prev_hash".
  assert.equal(indexVerificationOk("vault_audit", { ...good, indnatts: 2, indnkeyatts: 2 }), false);
  assert.equal(indexVerificationOk("vault_audit", { ...good, indnatts: 2, indnkeyatts: 1 }), false);
  assert.equal(indexVerificationOk("vault_audit", { ...good, indnatts: undefined }), false);
  assert.equal(indexVerificationOk("vault_audit", { ...good, index_columns: "event_hash" }), false);
  assert.equal(indexVerificationOk("vault_audit", { ...good, index_name: "other_idx" }), false);
  assert.equal(indexVerificationOk("audit_events", good), false);
  for (const bad of [null, undefined, 42, "ok", {}]) {
    assert.equal(indexVerificationOk("vault_audit", bad), false);
  }
});
console.log(`\nchain-integrity executed: ${passed} checks total`);
