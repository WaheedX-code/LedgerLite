-- AlterTable
-- Project 3, Deliverable 6 (API credential hardening): rotation support.
-- apiKeyPrevious holds the hash of the key a rotation replaced, and
-- apiKeyRotatedAt records when the rotation happened. The previous key
-- stays valid for the grace window (24 hours, see
-- API_KEY_ROTATION_GRACE_MS in lib/auth.ts) and then stops working.
-- Revoking a key clears both columns. No data is changed by this
-- migration: existing apiKey values are untouched. Hashing the legacy
-- plaintext values still stored in apiKey is a separate, deliberate
-- step — scripts/migrate-legacy-api-keys.mjs — run only after this
-- migration is applied, and only with --dry-run first.
ALTER TABLE "User" ADD COLUMN "apiKeyPrevious" TEXT;

ALTER TABLE "User" ADD COLUMN "apiKeyRotatedAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "User_apiKeyPrevious_key" ON "User"("apiKeyPrevious");
