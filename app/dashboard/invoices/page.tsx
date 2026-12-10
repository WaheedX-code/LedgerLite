import Link from "next/link";
import { getCurrentUser, isAdmin, ownerScope, hasCrossTenantRows } from "@/lib/auth";
import { logAdminCrossTenantListAccess } from "@/lib/audit";
import { prisma } from "@/lib/prisma";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.

function formatCents(cents: number) {
  return (cents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
  });
}

const statusColor: Record<string, string> = {
  draft: "text-ink/50",
  sent: "text-amber",
  paid: "text-forest",
};

export default async function InvoicesPage() {
  const user = await getCurrentUser();
  const where = ownerScope(user);

  const invoices = await prisma.invoice.findMany({
    where,
    orderBy: { createdAt: "desc" },
    include: { owner: isAdmin(user) },
  });

  // TICKET-01 / SR-2 (b): an ADMIN listing invoices that include at least
  // one row they don't own. One entry per request, same as GET /api/invoices.
  if (hasCrossTenantRows(user, invoices)) {
    await logAdminCrossTenantListAccess({ actorId: user.id, resourceType: "Invoice" });
  }

  return (
    <div>
      <div className="mb-8 flex items-center justify-between">
        <h1 className="font-display text-2xl font-semibold">Invoices</h1>
        <Link href="/dashboard/invoices/new" className="btn-primary">
          New invoice
        </Link>
      </div>
      <div>
        {invoices.map((inv) => (
          <Link key={inv.id} href={`/dashboard/invoices/${inv.id}`} className="block">
            <div className="ledger-row hover:bg-rule/10">
              <span>
                {inv.clientName}
                {isAdmin(user) && "owner" in inv && (
                  <span className="ml-2 font-mono text-xs text-ink/40">
                    ({(inv as any).owner?.email})
                  </span>
                )}
              </span>
              <span className={`font-mono text-xs uppercase ${statusColor[inv.status]}`}>
                {inv.status}
              </span>
              <span className="ledger-amount">{formatCents(inv.amountCents)}</span>
            </div>
          </Link>
        ))}
        {invoices.length === 0 && (
          <p className="py-6 text-sm text-ink/50">No invoices yet.</p>
        )}
      </div>
    </div>
  );
}
