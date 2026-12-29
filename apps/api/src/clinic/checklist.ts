/**
 * The WHO surgical safety checklist. The items are fixed here; the web labels them by key.
 * `na`: the item may be answered "not applicable".
 */
export const STAGES = ['sign_in', 'time_out', 'sign_out'] as const;
export type Stage = (typeof STAGES)[number];

export interface Item {
  key: string;
  na: boolean;
}

const item = (key: string, na = false): Item => ({ key, na });

export const CHECKLIST: Record<Stage, readonly Item[]> = {
  sign_in: [
    item('identity'),
    item('site_marked', true),
    item('consent'),
    item('anesthesia_check'),
    item('oximeter'),
    item('allergies'),
    item('airway'),
    item('blood_loss', true),
  ],
  time_out: [
    item('team_intro'),
    item('confirm_patient'),
    item('antibiotic', true),
    item('imaging', true),
    item('critical_events'),
    item('sterility'),
  ],
  sign_out: [
    item('procedure_recorded'),
    item('counts', true),
    item('specimens_labelled', true),
    item('equipment', true),
    item('recovery_plan'),
  ],
};

export type Answers = Record<string, 'done' | 'na'>;

/** Every item of the stage answered, nothing else, and "na" only where allowed. */
export const complete = (stage: Stage, answers: Answers): boolean =>
  Object.keys(answers).length === CHECKLIST[stage].length &&
  CHECKLIST[stage].every((i) => answers[i.key] === 'done' || (i.na && answers[i.key] === 'na'));
