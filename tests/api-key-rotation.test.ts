/**
 * Regression suite: API key rotation and legacy-key migration.
 *
 * Traces to: Project 1, Threat #8 (plaintext API key) and SR-3 (keys
 * hashed at rest, shown once); Project 3, Deliverable 6 (API credential
 * hardening). The boss's review found this deliverable only partly met:
 * new keys were hashed, but there was no way to rotate them, and the
 * old plaintext keys were still stored. This suite pins the rotation
 * path, the grace window, and the migration — including the rule that
 * a legacy plaintext value is never copied forward as a "previous" key,
 * because it could never authenticate in the first place.
 *
 * Nothing here touches a real database: Prisma is mocked throughout,
 * and the migration is exercised through its library function, not by
 * running the CLI script against Neon. The CLI script itself is only
 * imported for its hash function, which must equal lib/auth.ts's
 * hashApiKey — if the two ever disagree, the first test fails.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { prismaMock } from "./__mocks__/prisma";

vi.mock("@/lib/auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth")>("@/lib/auth");
  return {
    ...actual,
    getCurrentUser: vi.fn(),
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { getCurrentUser, hashApiKey, getUserByApiKey, UnauthenticatedError } from "@/lib/auth";
import {
  isHashedApiKey,
  generateRawApiKey,
  rotateApiKey,
  migrateLegacyApiKeys,
} from "@/lib/api-key-rotation";
import { hashLegacyApiKey } from "@/scripts/migrate-legacy-api-keys.mjs";
import { POST as rotatePost } from "@/app/api/account/api-key/rotate/route";
import { DELETE as revokeDelete, GET as keyStatusGet } from "@/app/api/account/api-key/route";

const mockedGetCurrentUser = vi.mocked(getCurrentUser);

const HASHED = "a".repeat(64);
const OTHER_HASHED = "b".repeat(64);
const LEGACY_PLAINTEXT = "test-api-key-123";
const RAW_KEY = "llk_live_test_rotation_raw_key_do_not_reuse";

function user(overrides: Record<string, unknown> = {}) {
  return {
    id: "user_rotation_test",
    email: "rotation@test.local",
    role: "MEMBER",
    apiKey: HASHED,
    apiKeyPrevious: null,
    apiKeyRotatedAt: null,
    createdAt: new Date("2026-01-01"),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("hash agreement between the migration script and lib/auth.ts", () => {
  it("hashes the same way, on several inputs", () => {
    for (const raw of [RAW_KEY, LEGACY_PLAINTEXT, "the-test-api-key", "llk_live_abc123"]) {
      expect(hashLegacyApiKey(raw)).toBe(hashApiKey(raw));
      expect(hashLegacyApiKey(raw)).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("classifies stored values the same way in both places", () => {
    expect(isHashedApiKey(HASHED)).toBe(true);
    expect(isHashedApiKey(LEGACY_PLAINTEXT)).toBe(false);
    expect(isHashedApiKey(null)).toBe(false);
    expect(isHashedApiKey("LLK_LIVE_UPPERCASE")).toBe(false);
  });
});

describe("generateRawApiKey", () => {
  it("produces llk_live_ keys that hash to 64 hex characters", () => {
    const raw = generateRawApiKey();
    expect(raw.startsWith("llk_live_")).toBe(true);
    expect(hashApiKey(raw)).toMatch(/^[0-9a-f]{64}$/);
    expect(generateRawApiKey()).not.toBe(raw);
  });
});

describe("rotateApiKey", () => {
  it("moves a hashed current key to previous and stores a fresh hash", async () => {
    prismaMock.user.findUnique.mockResolvedValue(user() as never);

    const { rawKey } = await rotateApiKey("user_rotation_test");

    expect(rawKey.startsWith("llk_live_")).toBe(true);
    const update = prismaMock.user.update.mock.calls[0][0];
    expect(update.where).toEqual({ id: "user_rotation_test" });
    expect(update.data.apiKeyPrevious).toBe(HASHED);
    expect(update.data.apiKey).toBe(hashApiKey(rawKey));
    expect(update.data.apiKeyRotatedAt).toBeInstanceOf(Date);
  });

  it("does NOT copy a legacy plaintext key to previous", async () => {
    prismaMock.user.findUnique.mockResolvedValue(user({ apiKey: LEGACY_PLAINTEXT }) as never);

    const { rawKey } = await rotateApiKey("user_rotation_test");

    const update = prismaMock.user.update.mock.calls[0][0];
    expect(update.data.apiKeyPrevious).toBeNull();
    expect(update.data.apiKey).toBe(hashApiKey(rawKey));
  });

  it("rotates cleanly when the user has no key at all", async () => {
    prismaMock.user.findUnique.mockResolvedValue(user({ apiKey: null }) as never);

    const { rawKey } = await rotateApiKey("user_rotation_test");

    const update = prismaMock.user.update.mock.calls[0][0];
    expect(update.data.apiKeyPrevious).toBeNull();
    expect(update.data.apiKey).toBe(hashApiKey(rawKey));
  });

  it("throws when the user does not exist", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null as never);
    await expect(rotateApiKey("user_missing")).rejects.toThrow("User not found");
  });
});

describe("getUserByApiKey grace window", () => {
  it("accepts the previous key inside the grace window", async () => {
    prismaMock.user.findUnique
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce(user({ apiKey: OTHER_HASHED, apiKeyPrevious: HASHED, apiKeyRotatedAt: new Date() }) as never);

    const found = await getUserByApiKey(RAW_KEY);

    expect(found?.id).toBe("user_rotation_test");
  });

  it("rejects the previous key after the grace window has passed", async () => {
    const expired = new Date(Date.now() - 25 * 60 * 60 * 1000);
    prismaMock.user.findUnique
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce(user({ apiKey: OTHER_HASHED, apiKeyPrevious: HASHED, apiKeyRotatedAt: expired }) as never);

    expect(await getUserByApiKey(RAW_KEY)).toBeNull();
  });

  it("rejects a previous key with no rotation timestamp", async () => {
    prismaMock.user.findUnique
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce(user({ apiKey: OTHER_HASHED, apiKeyPrevious: HASHED, apiKeyRotatedAt: null }) as never);

    expect(await getUserByApiKey(RAW_KEY)).toBeNull();
  });
});

describe("migrateLegacyApiKeys", () => {
  const rows = [
    { id: "user_hashed", apiKey: HASHED },
    { id: "user_legacy_1", apiKey: "test-api-key-123" },
    { id: "user_legacy_2", apiKey: "the-test-api-key" },
    { id: "user_nokey", apiKey: null },
  ];

  it("dry run reports without writing anything", async () => {
    prismaMock.user.findMany.mockResolvedValue(rows as never);

    const report = await migrateLegacyApiKeys({ dryRun: true });

    expect(report).toEqual({
      checked: 4,
      alreadyHashed: 1,
      legacy: 2,
      noKey: 1,
      migratedUserIds: ["user_legacy_1", "user_legacy_2"],
    });
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("hashes only the legacy keys, and never logs a raw value", async () => {
    prismaMock.user.findMany.mockResolvedValue(rows as never);

    const report = await migrateLegacyApiKeys({ dryRun: false });

    expect(report.migratedUserIds).toEqual(["user_legacy_1", "user_legacy_2"]);
    const updates = prismaMock.user.update.mock.calls.map((call) => call[0]);
    expect(updates).toHaveLength(2);
    expect(updates[0]).toEqual({
      where: { id: "user_legacy_1" },
      data: { apiKey: hashApiKey("test-api-key-123") },
    });
    expect(updates[1]).toEqual({
      where: { id: "user_legacy_2" },
      data: { apiKey: hashApiKey("the-test-api-key") },
    });
    // No raw key value appears in any write.
    for (const update of updates) {
      expect(JSON.stringify(update)).not.toContain("test-api-key");
    }
  });
});

describe("rotate route", () => {
  it("returns the raw key exactly once with status 201", async () => {
    mockedGetCurrentUser.mockResolvedValue(user() as never);
    prismaMock.user.findUnique.mockResolvedValue(user() as never);

    const res = await rotatePost(new NextRequest("http://localhost/api/account/api-key/rotate", { method: "POST" }));
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body.apiKey.startsWith("llk_live_")).toBe(true);
    expect(prismaMock.user.update.mock.calls[0][0].data.apiKey).toBe(hashApiKey(body.apiKey));
  });

  it("returns 401 without a session", async () => {
    mockedGetCurrentUser.mockRejectedValue(new UnauthenticatedError("No active session"));

    const res = await rotatePost(new NextRequest("http://localhost/api/account/api-key/rotate", { method: "POST" }));

    expect(res.status).toBe(401);
  });
});

describe("revoke route clears the previous key too", () => {
  it("DELETE nulls apiKey, apiKeyPrevious and apiKeyRotatedAt", async () => {
    mockedGetCurrentUser.mockResolvedValue(user() as never);

    const res = await revokeDelete(new NextRequest("http://localhost/api/account/api-key", { method: "DELETE" }));

    expect(res.status).toBe(204);
    expect(prismaMock.user.update.mock.calls[0][0]).toEqual({
      where: { id: "user_rotation_test" },
      data: { apiKey: null, apiKeyPrevious: null, apiKeyRotatedAt: null },
    });
  });

  it("GET reports both the current and the previous key", async () => {
    mockedGetCurrentUser.mockResolvedValue(user({ apiKeyPrevious: OTHER_HASHED }) as never);

    const res = await keyStatusGet(new NextRequest("http://localhost/api/account/api-key"));
    const body = await res.json();

    expect(body).toEqual({ hasApiKey: true, hasPreviousKey: true });
  });
});
