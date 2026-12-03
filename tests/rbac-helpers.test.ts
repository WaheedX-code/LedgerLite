/**
 * Regression suite: the lib/auth.ts authorization helpers.
 *
 * Traces to: Project 1, Threats #1/#2 (BOLA) and #6/#7 (audit trail);
 * Project 2, Rule 2 ("authorization checks always go through lib/auth.ts,
 * never re-implemented inline"); Project 3, Deliverable 3 (RBAC enforcement
 * audit). The boss's review found the rule was stated but not followed:
 * fourteen role comparisons were spread across eight files. This suite
 * pins the helpers that replaced them, so a future inline comparison
 * has a failing test to answer to, not just a coding-standard paragraph.
 *
 * These are pure functions — no Clerk session, no database — so no mocks
 * are needed. A User object here only needs id and role; the rest of the
 * fields are cast in because the helpers never read them.
 */
import { describe, it, expect, vi } from "vitest";
import type { User } from "@prisma/client";
import { prismaMock } from "./__mocks__/prisma";

// lib/auth.ts imports the real Prisma client via ./prisma, which runs
// `new PrismaClient()` at import time — and this copy has no generated
// client (prisma generate is network-blocked here). Mock it the same
// way every other test file does; the helpers under test never touch it.
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  isAdmin,
  ownerScope,
  isCrossTenantAdminRead,
  hasCrossTenantRows,
  assertOwnerOrAdmin,
  ForbiddenError,
} from "@/lib/auth";

const ADMIN = { id: "user_admin_test", role: "ADMIN" } as User;
const MEMBER = { id: "user_member_test", role: "MEMBER" } as User;
const OTHER_MEMBER = { id: "user_other_test", role: "MEMBER" } as User;

describe("isAdmin", () => {
  it("is true only for ADMIN", () => {
    expect(isAdmin(ADMIN)).toBe(true);
    expect(isAdmin(MEMBER)).toBe(false);
  });
});

describe("ownerScope", () => {
  it("gives an ADMIN an empty filter (sees all rows)", () => {
    expect(ownerScope(ADMIN)).toEqual({});
  });

  it("scopes a MEMBER to their own rows only", () => {
    expect(ownerScope(MEMBER)).toEqual({ ownerId: "user_member_test" });
  });
});

describe("isCrossTenantAdminRead", () => {
  it("is true when an ADMIN reads someone else's resource", () => {
    expect(isCrossTenantAdminRead(ADMIN, OTHER_MEMBER.id)).toBe(true);
  });

  it("is false when an ADMIN reads their own resource", () => {
    expect(isCrossTenantAdminRead(ADMIN, ADMIN.id)).toBe(false);
  });

  it("is false for a MEMBER even on someone else's resource", () => {
    // A MEMBER never gets that far — assertOwnerOrAdmin throws first —
    // but the predicate itself must not claim a cross-tenant admin read.
    expect(isCrossTenantAdminRead(MEMBER, OTHER_MEMBER.id)).toBe(false);
  });
});

describe("hasCrossTenantRows", () => {
  const adminsOwn = { ownerId: ADMIN.id };
  const membersOwn = { ownerId: MEMBER.id };
  const foreign = { ownerId: OTHER_MEMBER.id };

  it("is true when an ADMIN's result set contains a foreign row", () => {
    expect(hasCrossTenantRows(ADMIN, [adminsOwn, foreign])).toBe(true);
  });

  it("is false when an ADMIN's result set is only their own rows", () => {
    expect(hasCrossTenantRows(ADMIN, [adminsOwn])).toBe(false);
  });

  it("is false for an empty result set", () => {
    expect(hasCrossTenantRows(ADMIN, [])).toBe(false);
  });

  it("is false for a MEMBER whatever the rows are", () => {
    expect(hasCrossTenantRows(MEMBER, [membersOwn, foreign])).toBe(false);
  });
});

describe("assertOwnerOrAdmin still agrees with the helpers", () => {
  it("allows an ADMIN on a foreign resource (and the helper says so)", () => {
    expect(isCrossTenantAdminRead(ADMIN, OTHER_MEMBER.id)).toBe(true);
    expect(() => assertOwnerOrAdmin(ADMIN, OTHER_MEMBER.id)).not.toThrow();
  });

  it("throws for a MEMBER on a foreign resource", () => {
    expect(() => assertOwnerOrAdmin(MEMBER, OTHER_MEMBER.id)).toThrow(ForbiddenError);
  });

  it("allows a MEMBER on their own resource", () => {
    expect(() => assertOwnerOrAdmin(MEMBER, MEMBER.id)).not.toThrow();
  });
});
