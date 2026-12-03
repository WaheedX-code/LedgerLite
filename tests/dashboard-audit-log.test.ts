/**
 * Regression suite: dashboard admin reads leave an audit entry.
 *
 * Traces to: Project 1, SR-2 (b) and TICKET-01; Project 3, Deliverable 10.
 * The boss's review caught this one: the API list routes log an ADMIN
 * reading rows they don't own, but the three dashboard pages fetch the
 * same cross-tenant data with no audit call — "which is where most admin
 * reading happens." These tests call the real page functions with a
 * mocked session and a mocked Prisma client, and assert on the real
 * audit helper's writes.
 *
 * What is NOT covered here, honestly: the rendered page itself. These
 * tests prove the data-fetching and logging code runs; they do not
 * render JSX or click through a browser. The rendering is covered by
 * the live-app screenshots in the walkthrough, not by this suite.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { prismaMock } from "./__mocks__/prisma";

vi.mock("@/lib/auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth")>("@/lib/auth");
  return {
    ...actual,
    getCurrentUser: vi.fn(),
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

// The pages render next/link anchors; in a node test environment the
// component just needs to exist — nothing here renders the returned JSX.
vi.mock("next/link", () => ({ default: () => null }));

import { getCurrentUser } from "@/lib/auth";
import DashboardHome from "@/app/dashboard/page";
import InvoicesPage from "@/app/dashboard/invoices/page";
import ExpensesPage from "@/app/dashboard/expenses/page";

const mockedGetCurrentUser = vi.mocked(getCurrentUser);

const ADMIN = {
  id: "user_admin_dash_test",
  email: "admin-dash@test.local",
  role: "ADMIN",
  apiKey: null,
  createdAt: new Date("2026-01-01"),
};
const MEMBER = {
  id: "user_member_dash_test",
  email: "member-dash@test.local",
  role: "MEMBER",
  apiKey: null,
  createdAt: new Date("2026-01-01"),
};
const OTHER = {
  id: "user_other_dash_test",
  email: "other-dash@test.local",
  role: "MEMBER",
  apiKey: null,
  createdAt: new Date("2026-01-01"),
};

function invoice(id: string, ownerId: string) {
  return {
    id,
    ownerId,
    clientName: "Dash Client",
    amountCents: 5000,
    dueDate: new Date("2026-10-01"),
    status: "sent",
    createdAt: new Date("2026-09-01"),
    updatedAt: new Date("2026-09-01"),
  };
}

function expense(id: string, ownerId: string) {
  return {
    id,
    ownerId,
    description: "Dash expense",
    amountCents: 1000,
    category: "travel",
    incurredAt: new Date("2026-09-01"),
    createdAt: new Date("2026-09-01"),
  };
}

function auditCalls() {
  return prismaMock.auditLog.create.mock.calls.map((call) => call[0].data);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("InvoicesPage", () => {
  it("logs one ADMIN_CROSS_TENANT_ACCESS entry when an ADMIN lists a foreign invoice", async () => {
    mockedGetCurrentUser.mockResolvedValue(ADMIN as never);
    prismaMock.invoice.findMany.mockResolvedValue([
      invoice("inv_dash_1", ADMIN.id),
      invoice("inv_dash_2", OTHER.id),
    ] as never);

    await InvoicesPage();

    const calls = auditCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      actorId: ADMIN.id,
      action: "ADMIN_CROSS_TENANT_ACCESS",
      resourceType: "Invoice",
    });
  });

  it("logs nothing when an ADMIN lists only their own invoices", async () => {
    mockedGetCurrentUser.mockResolvedValue(ADMIN as never);
    prismaMock.invoice.findMany.mockResolvedValue([invoice("inv_dash_1", ADMIN.id)] as never);

    await InvoicesPage();

    expect(auditCalls()).toHaveLength(0);
  });

  it("scopes a MEMBER to their own invoices and logs nothing", async () => {
    mockedGetCurrentUser.mockResolvedValue(MEMBER as never);
    prismaMock.invoice.findMany.mockResolvedValue([invoice("inv_dash_1", MEMBER.id)] as never);

    await InvoicesPage();

    expect(prismaMock.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { ownerId: MEMBER.id } }),
    );
    expect(auditCalls()).toHaveLength(0);
  });
});

describe("ExpensesPage", () => {
  it("logs one entry when an ADMIN lists a foreign expense", async () => {
    mockedGetCurrentUser.mockResolvedValue(ADMIN as never);
    prismaMock.expense.findMany.mockResolvedValue([
      expense("exp_dash_1", ADMIN.id),
      expense("exp_dash_2", OTHER.id),
    ] as never);

    await ExpensesPage();

    const calls = auditCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      actorId: ADMIN.id,
      action: "ADMIN_CROSS_TENANT_ACCESS",
      resourceType: "Expense",
    });
  });

  it("logs nothing when an ADMIN lists only their own expenses", async () => {
    mockedGetCurrentUser.mockResolvedValue(ADMIN as never);
    prismaMock.expense.findMany.mockResolvedValue([expense("exp_dash_1", ADMIN.id)] as never);

    await ExpensesPage();

    expect(auditCalls()).toHaveLength(0);
  });
});

describe("DashboardHome", () => {
  it("logs one entry per resource type that contains a foreign row", async () => {
    mockedGetCurrentUser.mockResolvedValue(ADMIN as never);
    prismaMock.invoice.findMany.mockResolvedValue([invoice("inv_dash_1", OTHER.id)] as never);
    prismaMock.expense.findMany.mockResolvedValue([expense("exp_dash_1", ADMIN.id)] as never);

    await DashboardHome();

    const calls = auditCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ resourceType: "Invoice" });
  });

  it("logs nothing when an ADMIN's recent lists are only their own rows", async () => {
    mockedGetCurrentUser.mockResolvedValue(ADMIN as never);
    prismaMock.invoice.findMany.mockResolvedValue([invoice("inv_dash_1", ADMIN.id)] as never);
    prismaMock.expense.findMany.mockResolvedValue([expense("exp_dash_1", ADMIN.id)] as never);

    await DashboardHome();

    expect(auditCalls()).toHaveLength(0);
  });

  it("scopes a MEMBER's home lists to their own rows", async () => {
    mockedGetCurrentUser.mockResolvedValue(MEMBER as never);
    prismaMock.invoice.findMany.mockResolvedValue([invoice("inv_dash_1", MEMBER.id)] as never);
    prismaMock.expense.findMany.mockResolvedValue([expense("exp_dash_1", MEMBER.id)] as never);

    await DashboardHome();

    expect(prismaMock.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { ownerId: MEMBER.id } }),
    );
    expect(prismaMock.expense.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { ownerId: MEMBER.id } }),
    );
    expect(auditCalls()).toHaveLength(0);
  });
});
