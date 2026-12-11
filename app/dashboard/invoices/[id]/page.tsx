import { notFound } from "next/navigation";
import { getCurrentUser, assertOwnerOrAdmin, ForbiddenError } from "@/lib/auth";
import { logAdminCrossTenantAccess } from "@/lib/audit";
import { prisma } from "@/lib/prisma";
import StatusControl from "./status-control";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.

function formatCents(cents: number) {
  return (cents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
  });
}

export default async function InvoiceDetailPage(
  props: {
    params: Promise<{ id: string }>;
  }
) {
  const params = await props.params;
  const user = await getCurrentUser();
  const invoice = await prisma.invoice.findUnique({
    where: { id: params.id },
    include: { items: true },
  });

  if (!invoice) notFound();

  // The access-control check every request for THIS resource must pass.
  // This is the exact line Project 3's negative test asserts: a MEMBER
  // requesting another member's invoice ID gets a 403, not the data.
  try {
    assertOwnerOrAdmin(user, invoice.ownerId);
  } catch (e) {
    if (e instanceof ForbiddenError) notFound(); // 404, not 403 — avoids confirming the ID exists
    throw e;
  }

  // TICKET-01 / SR-2 (b): an ADMIN reading an invoice they do not own
  // leaves an audit entry, same as the API item routes. The dashboard
  // detail page is a read path, not just a view — without this, an
  // admin opening another member's invoice here is invisible to the
  // audit log. Logged after the ownership check, so a non-owner MEMBER
  // (404 above) never produces an entry.
  if (user.role === "ADMIN" && invoice.ownerId !== user.id) {
    await logAdminCrossTenantAccess({
      actorId: user.id,
      resourceType: "Invoice",
      resourceId: invoice.id,
      resourceOwnerId: invoice.ownerId,
    });
  }

  const total = invoice.items.reduce(
    (sum, item) => sum + item.quantity * item.unitPriceCents,
    0
  );

  return (
    <div className="max-w-xl">
      <div className="mb-8 flex items-center justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold">{invoice.clientName}</h1>
          <p className="text-sm text-ink/50">
            Due {new Date(invoice.dueDate).toLocaleDateString()}
          </p>
        </div>
        <StatusControl invoiceId={invoice.id} currentStatus={invoice.status} />
      </div>

      <div className="mb-6">
        {invoice.items.map((item) => (
          <div key={item.id} className="ledger-row">
            <span>
              {item.description}{" "}
              <span className="text-ink/40">× {item.quantity}</span>
            </span>
            <span />
            <span className="ledger-amount">
              {formatCents(item.quantity * item.unitPriceCents)}
            </span>
          </div>
        ))}
      </div>

      <div className="flex justify-end">
        <p className="font-mono text-2xl tabular-nums">{formatCents(total)}</p>
      </div>
    </div>
  );
}
