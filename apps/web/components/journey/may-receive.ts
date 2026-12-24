// Apart from the dialog, so that asking who may open it does not load it.
import { canCompany, type Access } from '../../lib/nav';

/** Taking a device in writes a record of it and an order, so it takes the right to both. */
export const mayReceive = (access: Access) =>
  access.modules.includes('maintenance') &&
  canCompany(access, 'maintenance.equipment.manage') &&
  (canCompany(access, 'maintenance.orders.manage') ||
    canCompany(access, 'maintenance.orders.report'));
