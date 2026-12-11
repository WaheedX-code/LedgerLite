import Link from "next/link";
import { getCurrentUser, ownerScope, hasCrossTenantRows } from "@/lib/auth";
import { logAdminCrossTenantListAccess } from "@/lib/audit";
import { prisma } from "@/lib/prisma";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.

function formatCents(cents: number) {
  return (cents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
  });
}

export default async function ExpensesPage() {
  const user = await getCurrentUser();
  const where = ownerScope(user);

  const expenses = await prisma.expense.findMany({
    where,
    orderBy: { createdAt: "desc" },
  });

  // TICKET-01 / SR-2 (b): an ADMIN listing expenses that include at least
  // one row they don't own. One entry per request, same as GET /api/expenses.
  if (hasCrossTenantRows(user, expenses)) {
    await logAdminCrossTenantListAccess({ actorId: user.id, resourceType: "Expense" });
  }

  return (
    <div>
      <div className="mb-8 flex items-center justify-between">
        <h1 className="font-display text-2xl font-semibold">Expenses</h1>
        <Link href="/dashboard/expenses/new" className="btn-primary">
          Log expense
        </Link>
      </div>
      <div>
        {expenses.map((exp) => (
          <div key={exp.id} className="ledger-row">
            <span>{exp.description}</span>
            <span className="font-mono text-xs uppercase text-ink/50">
              {exp.category}
            </span>
            <span className="ledger-amount">{formatCents(exp.amountCents)}</span>
          </div>
        ))}
        {expenses.length === 0 && (
          <p className="py-6 text-sm text-ink/50">No expenses logged yet.</p>
        )}
      </div>
    </div>
  );
}
