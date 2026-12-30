import type { DueChildren } from './immunization-data';

/** What the staff send the family themselves: in Arabic whatever the screen's language. */
export const vaccineMessage = (company: string, child: DueChildren['rows'][number]) =>
  `السلام عليكم، نذكّركم من ${company} بموعد تطعيم ${child.name}: ${child.doses
    .map((d) => `${d.vaccine} (الجرعة ${d.doseNo})`)
    .join('، ')}. نرجو مراجعتنا.`;
