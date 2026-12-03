import { auth } from "@clerk/nextjs/server";
import { PrismaClientKnownRequestError } from "@prisma/client/runtime/library";
import crypto from "crypto";
import { prisma } from "./prisma";
import type { User } from "@prisma/client";

/**
 * AUTHORIZATION — single source of truth.
 *
 * Coding standard (Project 2): NO route handler queries Prisma for a User's
 * own resources without going through getCurrentUser()/requireOwnerOrAdmin()
 * below. Access control lives HERE, once, not re-implemented per route —
 * that duplication is exactly how BOLA (Broken Object Level Authorization)
 * bugs get introduced. See Project 3 brief for the OWASP API Top 10 mapping.
 */

export class UnauthenticatedError extends Error {}
export class ForbiddenError extends Error {}

/** Resolves the Clerk session to our local User row. Creates the row on
 * first sight (JIT provisioning) so we never trust client-supplied identity.
 
 * Coding standard (Project 2, Rule 5 / TICKET-12): this upsert's `where`
 * clause is keyed on `id`, but `create` also writes `email`, a field with
 * its own independent unique constraint. If two near-simultaneous requests
 * for the same brand-new user both reach the `create` branch before either
 * transaction commits (observed in production — see Project 1, Threat #16,
 * digest 332712304), the first INSERT succeeds and the second throws a
 * Prisma P2002 unique-constraint error that this function must not let
 * propagate to an unhandled 500. On that specific, foreseeable race, we
 * re-fetch by `id`: the winning concurrent request will have created the
 * row by the time this catch runs. */
export async function getCurrentUser(): Promise<User> {
  const { userId } = await auth();
  if (!userId) throw new UnauthenticatedError("No active session");

  try {
    const user = await prisma.user.upsert({
      where: { id: userId },
      update: {},
      create: {
        id: userId,
        email: `${userId}@placeholder.local`, // replaced by a Clerk webhook in production; see README
        role: "MEMBER",
      },
    });
    return user;
  } catch (e) {
    if (e instanceof PrismaClientKnownRequestError && e.code === "P2002") {
      // Lost the create race to a concurrent request for the same user.
      // That request's row now exists — re-fetch it rather than fail.
      const existing = await prisma.user.findUnique({ where: { id: userId } });
      if (existing) return existing;
      // Vanishingly unlikely (the winning row would have to be deleted
      // between the P2002 and this re-fetch), but don't silently swallow
      // a state we can't actually recover from.
      throw e;
    }
    throw e;
  }
}

export function requireAdmin(user: User) {
  if (user.role !== "ADMIN") {
    throw new ForbiddenError("Admin role required");
  }
} 

/** Enforces: a MEMBER may only touch resources they own; an ADMIN may touch any.
 * This is the exact check Project 3's access-control tests assert against. */
export function assertOwnerOrAdmin(user: User, resourceOwnerId: string) {
  if (user.role === "ADMIN") return;
  if (user.id !== resourceOwnerId) {
    throw new ForbiddenError("You do not have access to this resource");
  }
}

/**
 * The role field is read in exactly one place: here. Every other file
 * asks one of these helpers instead of comparing user.role itself.
 * That is what "authorization lives here, once" means in practice —
 * the Project 2 coding standard (Rule 2) as written, which the old
 * code did not actually follow: fourteen role comparisons were spread
 * across eight files, and they had already drifted from each other.
 */
export function isAdmin(user: User): boolean {
  return user.role === "ADMIN";
}

/** The Prisma filter for "everything this user may see": an ADMIN sees
 * all rows, a MEMBER only their own. Same shape the routes used to
 * build inline with a ternary. */
export function ownerScope(user: User): { ownerId?: string } {
  return isAdmin(user) ? {} : { ownerId: user.id };
}

/** True when an ADMIN is looking at a resource owned by someone else —
 * the exact condition SR-2 says must leave an audit entry. */
export function isCrossTenantAdminRead(user: User, resourceOwnerId: string): boolean {
  return isAdmin(user) && resourceOwnerId !== user.id;
}

/** List version of the same condition: true when an ADMIN's result set
 * contains at least one row owned by someone else. A MEMBER's rows are
 * all their own, so this is false for them by construction. */
export function hasCrossTenantRows(user: User, rows: { ownerId: string }[]): boolean {
  return isAdmin(user) && rows.some((row) => row.ownerId !== user.id);
}

/** Validates the x-api-key header used by the public integration endpoint
 * (Project 3's OWASP API Top 10 target).
 *
 * TICKET-02 / TICKET-07 (Project 3): User.apiKey stores a SHA-256 hash,
 * never the raw key (see hashApiKey below, and app/api/account/api-key/
 * route.ts, which is the only place a raw key is ever generated or shown
 * to a user). This function must hash the incoming raw key with the same
 * algorithm before querying, or every legitimately generated key silently
 * fails to authenticate — that was a confirmed, prior to this fix: a freshly
 * generated key returned 401 "Invalid or missing API
 * key" from GET /api/v1/invoices/:id because the previous implementation
 * compared the raw incoming key directly against the hashed column via
 * `prisma.user.findUnique({ where: { apiKey } })`, which can never match. */
export function hashApiKey(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey).digest("hex");
}

/**
 * Rotation grace window (Project 3, Deliverable 6): after a key is
 * rotated, the previous key keeps working for this long so integrations
 * have time to switch over, then it stops. A key that was never rotated
 * has no grace period to draw on — apiKeyRotatedAt is null.
 */
export const API_KEY_ROTATION_GRACE_MS = 24 * 60 * 60 * 1000;

export async function getUserByApiKey(apiKey: string | null): Promise<User | null> {
  if (!apiKey) return null;
  const hashed = hashApiKey(apiKey);
  const byCurrent = await prisma.user.findUnique({ where: { apiKey: hashed } });
  if (byCurrent) return byCurrent;

  // Previous key, inside its grace window. Outside the window it is
  // simply dead — no error distinguishes "expired" from "wrong", so a
  // caller probing old keys learns nothing.
  const byPrevious = await prisma.user.findUnique({ where: { apiKeyPrevious: hashed } });
  if (!byPrevious || !byPrevious.apiKeyRotatedAt) return null;
  if (Date.now() - byPrevious.apiKeyRotatedAt.getTime() > API_KEY_ROTATION_GRACE_MS) {
    return null;
  }
  return byPrevious;
}
