/**
 * The National Early Warning Score 2 (Royal College of Physicians, 2017), SpO2 scale 1.
 * It supports the clinical judgement and does not replace it; not for children or pregnancy.
 */
export interface NewsInput {
  respiration: number | null;
  oxygen: number | null;
  onOxygen: boolean;
  bpSystolic: number | null;
  pulse: number | null;
  consciousness: 'alert' | 'voice' | 'pain' | 'unresponsive' | null;
  temperature: number | null;
}

export type NewsRisk = 'low' | 'low_medium' | 'medium' | 'high';
export type NewsResult =
  | { score: number; risk: NewsRisk; reason: null }
  | { score: null; risk: null; reason: 'incomplete' | 'age_unknown' | 'child' };

const none = (reason: 'incomplete' | 'age_unknown' | 'child'): NewsResult => ({
  score: null,
  risk: null,
  reason,
});

export function news2(v: NewsInput, ageYears: number | null): NewsResult {
  if (ageYears === null) return none('age_unknown');
  if (ageYears < 16) return none('child');
  const { respiration: rr, oxygen: spo2, bpSystolic: sbp, pulse, consciousness, temperature } = v;
  if (
    rr === null ||
    spo2 === null ||
    sbp === null ||
    pulse === null ||
    consciousness === null ||
    temperature === null
  ) {
    return none('incomplete');
  }
  const parts = [
    rr <= 8 ? 3 : rr <= 11 ? 1 : rr <= 20 ? 0 : rr <= 24 ? 2 : 3,
    spo2 <= 91 ? 3 : spo2 <= 93 ? 2 : spo2 <= 95 ? 1 : 0,
    v.onOxygen ? 2 : 0,
    sbp <= 90 ? 3 : sbp <= 100 ? 2 : sbp <= 110 ? 1 : sbp <= 219 ? 0 : 3,
    pulse <= 40 ? 3 : pulse <= 50 ? 1 : pulse <= 90 ? 0 : pulse <= 110 ? 1 : pulse <= 130 ? 2 : 3,
    consciousness === 'alert' ? 0 : 3,
    temperature <= 35
      ? 3
      : temperature <= 36
        ? 1
        : temperature <= 38
          ? 0
          : temperature <= 39
            ? 1
            : 2,
  ];
  const score = parts.reduce((a, b) => a + b, 0);
  const risk =
    score >= 7 ? 'high' : score >= 5 ? 'medium' : parts.includes(3) ? 'low_medium' : 'low';
  return { score, risk, reason: null };
}
