import { ApiError } from '../../lib/api';

/** Null when the server does not have the feature: a new web against the older server. */
export function unless404<T>(request: Promise<T>): Promise<T | null> {
  return request.catch((err) => {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  });
}

export type DayPart = 'any' | 'morning' | 'afternoon' | 'evening';

export const DAY_PART: Record<DayPart, string> = {
  any: 'أي وقت',
  morning: 'صباحًا',
  afternoon: 'بعد الظهر',
  evening: 'مساءً',
};

export interface AppointmentRequest {
  id: string;
  status: 'pending' | 'confirmed' | 'declined';
  name: string;
  phone: string;
  doctor: { id: string; name: string } | null;
  department: { id: string; name: string } | null;
  date: string;
  part: DayPart;
  note: string | null;
  createdAt: string;
  declineReason: string | null;
  booking: { date: string; startMinute: number | null; status: string; doctor: string } | null;
  matches: { id: string; name: string; fileNo: string }[];
}
