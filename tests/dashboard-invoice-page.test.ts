/**
 * TICKET-09 / SR-7 (page half) + TICKET-01 / SR-2 (b) (dashboard read path).
 *
 * The API routes all had negative-authorisation tests; the one ID-scoped
 * page in the app — the dashboard invoice detail page — had none, so a
 * future change could silently weaken its 404-for-non-owner behaviour
 * with nothing to catch it. These tests close that half of TICKET-09:
 * a non-owning MEMBER gets notFound (the dashboard's 404), never the
 * invoice data, and no audit entry.
 *
 * The same file also covers the TICKET-01 gap this page had: an ADMIN
 * opening an invoice they do not own is a cross-tenant read under
 * SR-2 (b), and until this change the dashboard read path wrote no
 * audit entry for it (only the API routes did). The page now logs it
 * via logAdminCrossTenantAccess, exactly like the API item routes.
 *
 * The page is a server component, so next/navigation is stubbed:
 * notFound() throws a marker error here, mirroring what Next does at
 * runtime (it throws to abort rendering). StatusControl is never
 * rendered by these tests — only the page function is called — so its
 * client hooks never execute.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { prismaMock } from "./__mocks__/prisma";

vi.mock("@/lib/auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth")>("@/lib/auth");
  return { ...actual, getCurrentUser: vi.fn() };
});
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
  useRouter: vi.fn(() => ({ refresh: vi.fn() })),
}));

import { getCurrentUser } from "@/lib/auth";
import InvoiceDetailPage from "@/app/dashboard/invoices/[id]/page";

const OWNER = { id: "user_owner_test", email: "owner@test.local", role: "MEMBER", apiKey: null };
const OTHER_MEMBER = { id: "user_other_test", email: "other@test.local", role: "MEMBER", apiKey: null };
const ADMIN = { id: "user_admin_test", email: "admin@test.local", role: "ADMIN", apiKey: null };

const INVOICE = {
  id: "inv_page_test_1",
  ownerId: OWNER.id,
  clientName: "Page Test Client",
  amountCents: 5000,
  status: "draft",
  dueDate: new Date("2026-11-01"),
  items: [],
};

describe("Dashboard invoice detail page — negative authorisation (TICKET-09)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 404 (notFound) for a MEMBER opening another member's invoice, with no audit entry", async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(OTHER_MEMBER as any);
    prismaMock.invoice.findUnique.mockResolvedValue(INVOICE as any);

    await expect(InvoiceDetailPage({ params: Promise.resolve({ id: INVOICE.id }) })).rejects.toThrow(
      "NEXT_NOT_FOUND"
    );
    expect(prismaMock.auditLog.create).not.toHaveBeenCalled();
  });

  it("returns 404 (notFound) for a genuinely nonexistent invoice ID", async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(OWNER as any);
    prismaMock.invoice.findUnique.mockResolvedValue(null);

    await expect(InvoiceDetailPage({ params: Promise.resolve({ id: "inv_does_not_exist" }) })).rejects.toThrow(
      "NEXT_NOT_FOUND"
    );
    expect(prismaMock.auditLog.create).not.toHaveBeenCalled();
  });

  it("renders for the owning MEMBER with no audit entry", async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(OWNER as any);
    prismaMock.invoice.findUnique.mockResolvedValue(INVOICE as any);

    const page = await InvoiceDetailPage({ params: Promise.resolve({ id: INVOICE.id }) });

    expect(page).toBeDefined();
    expect(prismaMock.auditLog.create).not.toHaveBeenCalled();
  });
});

describe("Dashboard invoice detail page — ADMIN cross-tenant read (TICKET-01 / SR-2 b)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("logs ADMIN_CROSS_TENANT_ACCESS when an ADMIN opens an invoice they do not own", async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(ADMIN as any);
    prismaMock.invoice.findUnique.mockResolvedValue(INVOICE as any);

    const page = await InvoiceDetailPage({ params: Promise.resolve({ id: INVOICE.id }) });

    expect(page).toBeDefined();
    expect(prismaMock.auditLog.create).toHaveBeenCalledTimes(1);
    expect(prismaMock.auditLog.create).toHaveBeenCalledWith({
      data: {
        actorId: ADMIN.id,
        action: "ADMIN_CROSS_TENANT_ACCESS",
        resourceType: "Invoice",
        resourceId: INVOICE.id,
        resourceOwnerId: OWNER.id,
      },
    });
  });

  it("does NOT log when an ADMIN opens their OWN invoice", async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(ADMIN as any);
    prismaMock.invoice.findUnique.mockResolvedValue({ ...INVOICE, ownerId: ADMIN.id } as any);

    const page = await InvoiceDetailPage({ params: Promise.resolve({ id: INVOICE.id }) });

    expect(page).toBeDefined();
    expect(prismaMock.auditLog.create).not.toHaveBeenCalled();
  });
});
