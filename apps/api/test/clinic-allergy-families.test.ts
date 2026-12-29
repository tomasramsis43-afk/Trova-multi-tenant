import { describe, expect, it } from 'vitest';
import { allergyHit } from '../src/clinic/allergy.js';

const hit = (allergies: string, ingredient: string) =>
  allergyHit(allergies, 'دواء', 'صنف', ingredient);

describe('allergy families', () => {
  it('catches a member by its ingredient, in either language', () => {
    for (const name of [
      'Amoxicillin',
      'ampicillin sodium',
      'Flucloxacillin',
      'piperacillin/tazobactam',
      'أموكسيسيلين',
      'أمبيسلين',
      'Augmentin 1g',
    ]) {
      expect(hit('بنسلين', name), name).toBe(true);
      expect(hit('Penicillin', name), name).toBe(true);
    }
    expect(allergyHit('البنسلين', 'Hibiotic N')).toBe(true);
    expect(hit('amoxicillin', 'Ampicillin')).toBe(true);
  });

  it('knows the other families', () => {
    expect(hit('cephalosporins', 'Ceftriaxone')).toBe(true);
    expect(hit('سلفا', 'Sulfamethoxazole + Trimethoprim')).toBe(true);
    expect(allergyHit('sulfa', 'Septrin')).toBe(true);
    for (const name of [
      'ibuprofen',
      'Diclofenac Sodium',
      'naproxen',
      'ketoprofen',
      'meloxicam',
      'acetylsalicylic acid',
      'celecoxib',
      'إيبوبروفين',
    ]) {
      expect(hit('أسبرين', name), name).toBe(true);
      expect(hit('NSAIDs', name), name).toBe(true);
    }
    expect(hit('مضادات الالتهاب غير الستيرويدية', 'ديكلوفيناك')).toBe(true);
    expect(hit('macrolides', 'azithromycin')).toBe(true);
    expect(hit('الكينولونات', 'Ciprofloxacin')).toBe(true);
    expect(hit('tetracycline', 'doxycycline')).toBe(true);
    expect(hit('كودايين', 'tramadol')).toBe(true);
    expect(hit('مورفين', 'Codeine phosphate')).toBe(true);
  });

  it('crosses from penicillin to cephalosporins, not back', () => {
    expect(hit('بنسلين', 'cefalexin')).toBe(true);
    expect(hit('cephalosporin', 'amoxicillin')).toBe(false);
  });

  it('keeps quiet about what is unrelated', () => {
    for (const name of ['Paracetamol', 'باراسيتامول', 'Gentamicin', 'penicillamine']) {
      expect(hit('بنسلين', name), name).toBe(false);
    }
    expect(hit('أسبرين', 'paracetamol')).toBe(false);
    // A salt is not the antibiotic family.
    expect(hit('sulfa', 'ferrous sulfate')).toBe(false);
    expect(hit('سلفا', 'سلفات الحديدوز')).toBe(false);
  });

  it('reads «nothing recorded» as nothing', () => {
    for (const none of [
      'لا يوجد',
      'لا توجد حساسية',
      'none',
      'NKDA',
      'No known allergies',
      'no known drug allergies.',
    ]) {
      for (const name of ['amoxicillin', 'none', 'لا يوجد', 'nkda']) {
        expect(allergyHit(none, name), `${none} / ${name}`).toBe(false);
      }
    }
    // Words that only begin the same way are still read.
    expect(hit('لا يتحمل البنسلين', 'amoxicillin')).toBe(true);
    expect(hit('no known allergies, penicillin', 'amoxicillin')).toBe(true);
  });
});
