import crypto from "crypto";
import { prisma } from "./prisma";
import { hashApiKey, API_KEY_ROTATION_GRACE_MS } from "./auth";

/**
 * API key rotation and legacy-key migration (Project 3, Deliverable 6).
 *
 * The apiKeyPrevious / apiKeyRotatedAt columns come from the
 * 20261203120000_api_key_rotation migration. Run `prisma generate`
 * after applying that migration — the generated client is what gives
 * these fields their types. Nothing in this file runs against a live
 * database on its own: rotateApiKey runs behind the /api/account/api-key
 * /rotate route, and migrateLegacyApiKeys runs only when someone
 * deliberately executes scripts/migrate-legacy-api-keys.mjs.
 */

export { API_KEY_ROTATION_GRACE_MS };

/** A stored apiKey value is a hash exactly when it is 64 lowercase
 * hex characters — the output of SHA-256. Anything else in the column
 * is a legacy plaintext key, stored before TICKET-02. (A generated raw
 * key is `llk_live_` + base64url, so it can never match this shape.) */
export function isHashedApiKey(value: string | null): boolean {
  return value !== null && /^[0-9a-f]{64}$/.test(value);
}

/** 32 random bytes, base64url-encoded — sk_live_-style prefix so a key
 * is recognizable as a LedgerLite key in logs/screenshots without
 * resembling a real Stripe/Clerk key. Moved here from
 * app/api/account/api-key/route.ts so rotation generates keys the same
 * way issuance does, instead of duplicating the format in two places. */
export function generateRawApiKey(): string {
  const random = crypto.randomBytes(32).toString("base64url");
  return `llk_live_${random}`;
}

/**
 * Rotate one user's key: the current hash (if it is a hash) moves to
 * apiKeyPrevious, a fresh key takes its place, and the raw new key is
 * returned exactly once — the caller must show it to the user and
 * never store or log it. The previous key keeps working until
 * API_KEY_ROTATION_GRACE_MS has passed since the rotation.
 *
 * If the current value is a legacy plaintext key, it is NOT copied to
 * apiKeyPrevious: a plaintext value could never authenticate (the
 * lookup hashes its input), so there is nothing to preserve — copying
 * it would keep a plaintext secret in the database for another day.
 */
export async function rotateApiKey(userId: string): Promise<{ rawKey: string }> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new Error("User not found");

  const rawKey = generateRawApiKey();
  const hashed = hashApiKey(rawKey);

  await prisma.user.update({
    where: { id: userId },
    data: {
      apiKeyPrevious: isHashedApiKey(user.apiKey) ? user.apiKey : null,
      apiKey: hashed,
      apiKeyRotatedAt: new Date(),
    },
  });

  return { rawKey };
}

export type LegacyKeyMigrationReport = {
  checked: number;
  alreadyHashed: number;
  legacy: number;
  noKey: number;
  /** User ids whose legacy key was hashed in this run (dry run: would be). */
  migratedUserIds: string[];
};

/**
 * Hash legacy plaintext apiKey values in place. Only users whose stored
 * value is NOT a 64-hex hash are touched; already-hashed keys and users
 * with no key are left alone. Returns counts and the ids it changed —
 * raw key values are never returned or logged.
 *
 * Run with dryRun: true first and read the report before running it
 * for real. This function is also what scripts/migrate-legacy-api-keys
 * .mjs calls; the script is the operator's entry point, this is the
 * logic, so the two can never drift apart unnoticed.
 */
export async function migrateLegacyApiKeys(options: {
  dryRun: boolean;
}): Promise<LegacyKeyMigrationReport> {
  const users = await prisma.user.findMany({ select: { id: true, apiKey: true } });

  const report: LegacyKeyMigrationReport = {
    checked: users.length,
    alreadyHashed: 0,
    legacy: 0,
    noKey: 0,
    migratedUserIds: [],
  };

  for (const user of users) {
    if (user.apiKey === null) {
      report.noKey += 1;
      continue;
    }
    if (isHashedApiKey(user.apiKey)) {
      report.alreadyHashed += 1;
      continue;
    }
    report.legacy += 1;
    if (!options.dryRun) {
      await prisma.user.update({
        where: { id: user.id },
        data: { apiKey: hashApiKey(user.apiKey) },
      });
    }
    report.migratedUserIds.push(user.id);
  }

  return report;
}
