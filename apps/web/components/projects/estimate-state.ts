import { tr } from '../../lib/i18n';
import type { EstimateRow } from './estimate-data';

export const estimateState = (status: EstimateRow['status']) =>
  status === 'converted'
    ? { text: tr('تحولت إلى عقد'), tone: 'is-ok' }
    : status === 'rejected'
      ? { text: tr('مرفوضة'), tone: 'is-bad' }
      : { text: tr('قيد العرض'), tone: 'is-warn' };
