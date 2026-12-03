#!/usr/bin/env node
/**
 * npm audit gate — block on high, with named exceptions only.
 *
 * Replaces the old `npm audit --audit-level=critical` step (Step 5,
 * Entry 1: the threshold was lowered to critical-only on 2026-08-24
 * because the high findings were dominated by the Next.js 14.2.35
 * advisories in TICKET-P2-01). `--audit-level` cannot express "high,
 * except these reviewed advisories", so this script is the gate now:
 * it runs `npm audit --json` and fails on ANY high- or critical-
 * severity advisory whose GHSA ID is not in
 * scripts/npm-audit-exceptions.json, unexpired, with a dated revert
 * condition. A new high advisory merges only after a human reviews it
 * by name and adds it here.
 *
 * Fail-closed rules:
 *   - npm audit cannot run, or its output is not JSON -> exit 2.
 *   - An advisory at high/critical with no GHSA ID in its URL -> exit 1
 *     (unknown identifiers must be reviewed, never auto-passed).
 *   - An exception past its `expires` date -> treated as absent.
 *   - An exception listed here that no longer appears in the audit ->
 *     warning only (the finding is gone; prune the entry when convenient).
 *
 * Local verification: the audit endpoint is not reachable from every
 * environment, so NPM_AUDIT_GATE_AUDIT_JSON may point at a
 * pre-generated `npm audit --json` file instead of running npm audit.
 * CI never sets it.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXCEPTIONS_PATH = join(HERE, "npm-audit-exceptions.json");
const BLOCKING = new Set(["high", "critical"]);
const GHSA_RE = /(GHSA-[a-z0-9-]+)/;

function loadAuditJson() {
  const override = process.env.NPM_AUDIT_GATE_AUDIT_JSON;
  if (override) {
    return JSON.parse(readFileSync(override, "utf8"));
  }
  let out;
  try {
    out = execFileSync("npm", ["audit", "--json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (e) {
    // npm audit exits 1 when vulnerabilities are found; that is the
    // normal path — the JSON on stdout is still what we evaluate.
    // Any other failure (no stdout, spawn error) is fail-closed.
    if (e && typeof e.stdout === "string" && e.stdout.trim().length > 0) {
      out = e.stdout;
    } else {
      console.error("npm-audit-gate: could not run `npm audit --json`.");
      if (e && e.message) console.error(String(e.message).split("\n").slice(0, 3).join("\n"));
      process.exit(2);
    }
  }
  try {
    return JSON.parse(out);
  } catch {
    console.error("npm-audit-gate: `npm audit --json` did not return JSON. Failing closed.");
    process.exit(2);
  }
}

function loadExceptions() {
  let data;
  try {
    data = JSON.parse(readFileSync(EXCEPTIONS_PATH, "utf8"));
  } catch (e) {
    console.error(`npm-audit-gate: cannot read ${EXCEPTIONS_PATH}: ${e.message}`);
    process.exit(2);
  }
  const today = new Date().toISOString().slice(0, 10);
  const map = new Map();
  for (const entry of data.exceptions ?? []) {
    if (!entry.ghsa || !entry.expires) {
      console.error(`npm-audit-gate: exception entry missing ghsa/expires: ${JSON.stringify(entry)}`);
      process.exit(2);
    }
    if (entry.expires < today) {
      console.error(
        `npm-audit-gate: exception ${entry.ghsa} expired on ${entry.expires} and is no longer honoured.`
      );
      continue;
    }
    map.set(entry.ghsa, entry);
  }
  return map;
}

const audit = loadAuditJson();
const exceptions = loadExceptions();
const seen = new Set();
const failures = [];
const allowed = [];

const vulnerabilities = audit.vulnerabilities ?? {};
for (const [pkg, vuln] of Object.entries(vulnerabilities)) {
  const via = Array.isArray(vuln.via) ? vuln.via : [];
  for (const item of via) {
    // A string in `via` is a dependency-path element, not an advisory.
    if (typeof item === "string") continue;
    if (!item || !BLOCKING.has(item.severity)) continue;
    const match = GHSA_RE.exec(item.url ?? "");
    const id = match ? match[1] : null;
    if (!id) {
      failures.push({
        pkg,
        id: `npm-advisory-${item.source ?? "unknown"}`,
        severity: item.severity,
        title: item.title ?? "(no title)",
        reason: "no GHSA ID — must be reviewed by name before it can pass",
      });
      continue;
    }
    seen.add(id);
    const entry = exceptions.get(id);
    if (entry) {
      allowed.push({ pkg, id, severity: item.severity, title: item.title, expires: entry.expires });
    } else {
      failures.push({ pkg, id, severity: item.severity, title: item.title ?? "(no title)" });
    }
  }
}

for (const id of exceptions.keys()) {
  if (!seen.has(id)) {
    console.warn(`npm-audit-gate: warning — exception ${id} no longer appears in the audit. Prune it.`);
  }
}

for (const a of allowed) {
  console.log(`allowed (excepted): [${a.severity}] ${a.id} in ${a.pkg} — ${a.title} (expires ${a.expires})`);
}

if (failures.length > 0) {
  console.error(`\nnpm-audit-gate: FAIL — ${failures.length} unexcepted high/critical advisories:`);
  for (const f of failures) {
    console.error(`  [${f.severity}] ${f.id} in ${f.pkg} — ${f.title}${f.reason ? ` (${f.reason})` : ""}`);
  }
  console.error(
    "Review each advisory by name. If it is a real, accepted risk, add it to scripts/npm-audit-exceptions.json with a reason, a revert condition and an expiry date. Otherwise fix the dependency."
  );
  process.exit(1);
}

const counts = audit.metadata?.vulnerabilities ?? {};
console.log(
  `\nnpm-audit-gate: PASS — audit reports ${counts.total ?? "?"} vulnerabilities ` +
    `(critical ${counts.critical ?? "?"}, high ${counts.high ?? "?"}, moderate ${counts.moderate ?? "?"}); ` +
    `${allowed.length} high/critical advisories passed under named exceptions, 0 unexcepted.`
);
