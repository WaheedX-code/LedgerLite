import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, UnauthenticatedError } from "@/lib/auth";
import { rotateApiKey } from "@/lib/api-key-rotation";

/**
 * POST /api/account/api-key/rotate — rotate the caller's own key.
 *
 * Project 3, Deliverable 6: the rotation path the brief requires.
 * The current key's hash moves to apiKeyPrevious and stays valid for
 * the 24-hour grace window (see API_KEY_ROTATION_GRACE_MS in
 * lib/auth.ts); a fresh key takes its place and is returned exactly
 * once, in this response — same once-only rule as generation (SR-3).
 * Rotating again replaces the previous key: there is only ever one
 * previous key, so an integration gets one grace window, not a chain.
 */
export async function POST(_req: NextRequest) {
  try {
    const user = await getCurrentUser();
    const { rawKey } = await rotateApiKey(user.id);
    return NextResponse.json({ apiKey: rawKey }, { status: 201 });
  } catch (e) {
    if (e instanceof UnauthenticatedError) {
      return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });
    }
    throw e;
  }
}
