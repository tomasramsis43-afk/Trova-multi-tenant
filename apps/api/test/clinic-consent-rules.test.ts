import { describe, expect, it } from 'vitest';
import { STARTERS, CONSENT_KINDS } from '../src/clinic/consent-starters.js';
import { neededFor, signerError, signersFor } from '../src/clinic/consents.js';

const who = (patient: boolean, guardian: boolean, reason = false) => ({
  patient,
  guardian,
  reason,
});

describe('who signs a consent', () => {
  it('depends on the age at signing', () => {
    expect([14, 15, 17, 18, null].map(signersFor)).toEqual([
      'guardian',
      'both',
      'both',
      'patient',
      'unknown',
    ]);
  });

  it('takes a guardian alone under 15', () => {
    expect(signerError(14, who(false, true))).toBeNull();
    expect(signerError(14, who(true, false))).toBe('GUARDIAN_ONLY');
    expect(signerError(14, who(true, true))).toBe('GUARDIAN_ONLY');
  });

  it('takes both from 15 to under 18, and either one for a refusal', () => {
    for (const age of [15, 17]) {
      expect(signerError(age, who(true, true))).toBeNull();
      expect(signerError(age, who(true, false))).toBe('BOTH_SIGNERS_REQUIRED');
      expect(signerError(age, who(false, true))).toBe('BOTH_SIGNERS_REQUIRED');
      expect(signerError(age, who(true, false), true)).toBeNull();
    }
  });

  it('takes the adult, or a representative with a reason', () => {
    expect(signerError(18, who(true, false))).toBeNull();
    expect(signerError(18, who(false, true))).toBe('INCAPACITY_REASON_REQUIRED');
    expect(signerError(18, who(false, true, true))).toBeNull();
    expect(signerError(18, who(true, true, true))).toBe('ONE_SIGNER');
  });

  it('lets an unknown age through, but not nobody', () => {
    expect(signerError(null, who(true, false))).toBeNull();
    expect(signerError(null, who(false, true))).toBeNull();
    expect(signerError(null, who(false, false))).toBe('SIGNER_REQUIRED');
  });

  it('asks for an anesthesia consent unless it is local or none', () => {
    expect(neededFor('local')).toEqual(['procedure']);
    expect(neededFor('none')).toEqual(['procedure']);
    expect(neededFor('general')).toEqual(['procedure', 'anesthesia']);
    expect(neededFor(null)).toEqual(['procedure', 'anesthesia']);
  });

  it('has a starting wording for every kind', () => {
    expect(STARTERS.map((s) => s.kind)).toEqual([...CONSENT_KINDS]);
  });
});
