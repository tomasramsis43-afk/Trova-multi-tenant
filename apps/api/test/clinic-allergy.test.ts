import { describe, expect, it } from 'vitest';
import { allergyHit } from '../src/clinic/allergy.js';

describe('allergy match', () => {
  it('reads Arabic however it was typed', () => {
    expect(allergyHit('حساسية من البنسلين', 'بنسلين 500')).toBe(true);
    expect(allergyHit('أَسبرين', 'اسبرين أطفال')).toBe(true);
    expect(allergyHit('سلفا، يود؛ لاتكس', 'صبغة اليود')).toBe(true);
    expect(allergyHit('بنسلين وأسبرين', 'أسبرين')).toBe(true);
    expect(allergyHit('البنسلين و الأسبرين', 'أسبرين 100 مجم')).toBe(true);
  });

  it('matches either way round, in any case, and by the stock name', () => {
    expect(allergyHit('Penicillin, Sulfa', 'PENICILLIN G')).toBe(true);
    expect(allergyHit('amoxicillin trihydrate', 'Amoxicillin')).toBe(true);
    expect(allergyHit('Augmentin\nIbuprofen', 'capsules', 'Augmentin 1g')).toBe(true);
  });

  it('keeps quiet otherwise', () => {
    expect(allergyHit(null, 'Paracetamol')).toBe(false);
    expect(allergyHit('لا يوجد', 'Paracetamol')).toBe(false);
    expect(allergyHit('البنسلين', 'باراسيتامول')).toBe(false);
    // Too short to mean anything.
    expect(allergyHit('من، لا', 'ليمون')).toBe(false);
  });
});
