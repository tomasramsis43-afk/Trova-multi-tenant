import type { TenantTx } from '@trova/db';

const CUSTOMER_CODE = 'CLINIC-CASH';
const CUSTOMER = 'مرضى العيادة (نقدي)';

/** The one customer every cash patient is billed as; `saved` is the id in the clinic settings. */
export async function walkInCustomer(tx: TenantTx, tenantId: string, saved: string | null) {
  if (saved) {
    const c = await tx.customer.findUnique({ where: { id: saved }, select: { isActive: true } });
    if (c?.isActive) return saved;
  }
  // Saving the billing settings locks nothing: two first collections may arrive together.
  const made = await tx.customer.upsert({
    where: { tenantId_code: { tenantId, code: CUSTOMER_CODE } },
    create: { tenantId, code: CUSTOMER_CODE, nameAr: CUSTOMER, nameEn: 'Clinic cash patients' },
    update: { isActive: true },
    select: { id: true },
  });
  // A pharmacy may get here before the clinic ever saved its settings: nothing to remember then.
  await tx.clinicSettings.updateMany({ where: { tenantId }, data: { customerId: made.id } });
  return made.id;
}
