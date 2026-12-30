/** Who may sign a consent and how long it holds. Pure: the age and the days come in. */
export type Signers = 'guardian' | 'both' | 'patient' | 'unknown';

export const signersFor = (age: number | null): Signers =>
  age === null ? 'unknown' : age < 15 ? 'guardian' : age < 18 ? 'both' : 'patient';

export interface Signed {
  /** The patient signs for themself. */
  patient: boolean;
  /** A guardian or representative signs. */
  guardian: boolean;
  /** Why a representative signs for an adult. */
  reason: boolean;
}

/**
 * What is wrong with who signed, or null. A refusal by either the patient or the guardian of
 * someone aged 15 to 17 is already a refusal; a signature needs both.
 */
export function signerError(age: number | null, s: Signed, refusal = false): string | null {
  if (!s.patient && !s.guardian) return 'SIGNER_REQUIRED';
  switch (signersFor(age)) {
    case 'guardian':
      return !s.guardian || s.patient ? 'GUARDIAN_ONLY' : null;
    case 'both':
      return !refusal && !(s.patient && s.guardian) ? 'BOTH_SIGNERS_REQUIRED' : null;
    case 'patient':
      if (s.patient && s.guardian) return 'ONE_SIGNER';
      return s.guardian && !s.reason ? 'INCAPACITY_REASON_REQUIRED' : null;
    case 'unknown':
      return null;
  }
}

export type NeededKind = 'procedure' | 'anesthesia';

/** Local or no anesthesia needs no consent of its own. */
export const neededFor = (anesthesia: string | null): NeededKind[] =>
  anesthesia === 'local' || anesthesia === 'none' ? ['procedure'] : ['procedure', 'anesthesia'];
