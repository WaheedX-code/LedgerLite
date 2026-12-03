
import { prisma } from "@/lib/prisma";

// Deliberate Rule 1 violation for the blocked-merge proof: raw request
// body spread straight into a Prisma write, no Zod validation.
export async function seededVuln(body: any) {
  return prisma.invoice.create({ data: { ...body } });
}
