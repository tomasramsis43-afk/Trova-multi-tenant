import { CLINIC_REPORTS } from './clinic.js';
import type { ReportDef } from './types.js';

/** Every report the server knows. Each line of business keeps its own in its own file. */
export const REPORTS: readonly ReportDef[] = [...CLINIC_REPORTS];
