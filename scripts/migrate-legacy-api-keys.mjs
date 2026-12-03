#!/usr/bin/env node
/**
 * One-off migration: hash legacy plaintext API keys in place.
 *
 * Project 3, Deliverable 6. Before TICKET-02, User.apiKey stored raw
 * keys; the lookup now hashes its input, so those values can never
 * authenticate — they are dead weight that is still, in plain sight,
 * a secret. This script replaces each one with its SHA-256 hash, using
 * exactly the algorithm in lib/auth.ts hashApiKey (the equality is
 * covered by tests/api-key-rotation.test.ts — if the two ever disagree,
 * that test fails first).
 *
 * Run AFTER applying the 20261203120000_api_key_rotation migration,
 * and AFTER `prisma generate` (this script uses the generated client).
 *
 *   node scripts/migrate-legacy-api-keys.mjs --dry-run   # report only
 *   node scripts/migrate-legacy-api-keys.mjs              # hash them
 *
 * Needs DATABASE_URL in the environment (see .env.local). Prints
 * counts and user ids only — raw key values are never printed, logged,
 * or returned. Run it once, against the live Neon database, with the
 * application stopped or in maintenance if you can: a key hashed
 * mid-request is harmless (the old plaintext value never
 * authenticated), but do not run it twice concurrently.
 */
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";

// PrismaClient is imported lazily inside main(), not at the top: this
// file is also imported by the test suite for its hash function, and
// importing @prisma/client at module load requires a generated client
// to exist. The CLI path below is the only place that needs one.

export function hashLegacyApiKey(rawKey) {
  return crypto.createHash("sha256").update(rawKey).digest("hex");
}

function isHashedApiKey(value) {
  return value !== null && /^[0-9a-f]{64}$/.test(value);
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is not set. See .env.local.");
    process.exitCode = 1;
    return;
  }

  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient();
  try {
    const users = await prisma.user.findMany({ select: { id: true, apiKey: true } });

    let alreadyHashed = 0;
    let noKey = 0;
    const legacy = [];
    for (const user of users) {
      if (user.apiKey === null) {
        noKey += 1;
      } else if (isHashedApiKey(user.apiKey)) {
        alreadyHashed += 1;
      } else {
        legacy.push(user);
      }
    }

    console.log(`Checked ${users.length} users: ${alreadyHashed} already hashed, ${noKey} with no key, ${legacy.length} legacy plaintext.`);
    if (legacy.length === 0) return;

    if (dryRun) {
      console.log(`Dry run: would hash ${legacy.length} keys for user ids: ${legacy.map((u) => u.id).join(", ")}`);
      return;
    }

    for (const user of legacy) {
      await prisma.user.update({
        where: { id: user.id },
        data: { apiKey: hashLegacyApiKey(user.apiKey) },
      });
    }
    console.log(`Hashed ${legacy.length} legacy keys for user ids: ${legacy.map((u) => u.id).join(", ")}`);
    console.log("Verify with: SELECT id FROM \"User\" WHERE \"apiKey\" IS NOT NULL AND \"apiKey\" !~ '^[0-9a-f]{64}$'; -- expect 0 rows");
  } finally {
    await prisma.$disconnect();
  }
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
