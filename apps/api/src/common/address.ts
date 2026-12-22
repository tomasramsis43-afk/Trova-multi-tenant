import { z } from 'zod';

const part = (max: number) => z.string().trim().min(1).max(max).nullable();

/** A postal address, part by part, as tax invoices want it. */
export const AddressFields = {
  street: part(200),
  buildingNo: part(20),
  district: part(100),
  city: part(100),
  postalCode: part(20),
};
