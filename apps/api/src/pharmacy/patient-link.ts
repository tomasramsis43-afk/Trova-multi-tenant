import type { TenantTx } from '@trova/db';

/**
 * The number as it is matched: digits only, and a Saudi or Egyptian mobile written with its
 * country code is the same number as the local one.
 */
export const digits = (phone: string): string => {
  const d = phone
    .replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) & 0xf))
    .replace(/\D/g, '')
    .replace(/^00/, '');
  const local = /^(?:966(5\d{8})|20(1\d{9}))$/.exec(d);
  if (local) return `0${local[1] ?? local[2]}`;
  return /^5\d{8}$/.test(d) ? `0${d}` : d;
};

/** Puts the invoice in the file of the patient with this phone; without a file, nothing. */
export async function linkPatient(
  tx: TenantTx,
  tenantId: string,
  invoiceId: string,
  phone: string | null | undefined,
): Promise<void> {
  const key = digits(phone ?? '');
  if (!key) return;
  const patient = await tx.pharmacyPatient.findUnique({
    where: { tenantId_phone: { tenantId, phone: key } },
    select: { id: true },
  });
  if (!patient) return;
  await tx.pharmacyPatientSale.createMany({
    data: { tenantId, invoiceId, patientId: patient.id },
    skipDuplicates: true,
  });
}
