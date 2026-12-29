/**
 * Starting wordings, one per kind, written for this program. They are a draft to edit: the
 * facility has its forms reviewed by its legal and medical officers before using them.
 */
export const CONSENT_KINDS = [
  'general',
  'procedure',
  'anesthesia',
  'transfusion',
  'photography',
  'refusal',
  'other',
] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];

export interface Starter {
  kind: ConsentKind;
  titleAr: string;
  titleEn: string;
  bodyAr: string;
  bodyEn: string;
}

const starter = (
  kind: ConsentKind,
  titleAr: string,
  titleEn: string,
  bodyAr: string,
  bodyEn: string,
): Starter => ({ kind, titleAr, titleEn, bodyAr, bodyEn });

export const STARTERS: readonly Starter[] = [
  starter(
    'general',
    'الموافقة على العلاج والإدخال',
    'Consent to treatment and admission',
    'أوافق على أن يفحصني الفريق الطبي ويعالجني بالوسائل المعتادة، ومنها الفحوص والأدوية والرعاية التمريضية، وعلى إدخالي إلى المنشأة إن لزم. علمت أن الإجراءات التي تتطلب موافقة خاصة تُعرض عليّ على حدة، وأن لي أن أسأل وأن أسحب موافقتي في أي وقت.',
    'I agree to be examined and treated by the medical team in the usual ways, including tests, medicines and nursing care, and to be admitted if needed. Procedures that need their own consent will be put to me separately. I may ask questions and withdraw my consent at any time.',
  ),
  starter(
    'procedure',
    'الموافقة على إجراء أو عملية جراحية',
    'Consent to a procedure or operation',
    'شرح لي الطبيب الإجراء المذكور في هذا الإقرار، ونتيجته المتوقعة ومخاطره والبدائل المتاحة وما قد يحدث إن امتنعت عنه، وأتيحت لي فرصة السؤال. أوافق على إجرائه، وعلى ما يضطر إليه الفريق أثناءه لإنقاذ الحياة أو منع ضرر جسيم.',
    'The doctor explained the procedure named in this form, its expected result, its risks, the alternatives and what may happen if I decline, and I could ask questions. I agree to it, and to what the team must do during it to save life or prevent serious harm.',
  ),
  starter(
    'anesthesia',
    'الموافقة على التخدير أو التهدئة',
    'Consent to anesthesia or sedation',
    'شُرح لي نوع التخدير أو التهدئة المقترح ومخاطره والبدائل، وأعلم أن الخطة قد تتغير بحسب حالتي أثناء الإجراء. التزمت بإبلاغ الفريق بأمراضي وأدويتي وحساسيتي وآخر وقت تناولت فيه طعامًا أو شرابًا، وأوافق على التخدير.',
    'The proposed anesthesia or sedation, its risks and the alternatives were explained to me, and the plan may change with my condition during the procedure. I have told the team about my illnesses, medicines, allergies and when I last ate or drank, and I agree.',
  ),
  starter(
    'transfusion',
    'الموافقة على نقل الدم أو مشتقاته',
    'Consent to blood transfusion',
    'شُرح لي سبب الحاجة إلى نقل الدم أو مشتقاته، وفائدته ومخاطره ومنها التحسس وانتقال العدوى رغم الفحص، والبدائل المتاحة. أوافق على النقل خلال هذه الفترة من العلاج.',
    'The need for blood or blood products, the benefit, the risks, including reactions and infection despite screening, and the alternatives were explained to me. I agree to transfusion during this course of care.',
  ),
  starter(
    'photography',
    'الموافقة على التصوير',
    'Consent to photography',
    'أوافق على تصوير الجزء اللازم من حالتي لحفظه في ملفي الطبي ومتابعة العلاج. لا تُنشر الصور ولا تُستعمل في التعليم أو الدعاية إلا بموافقة مكتوبة أخرى، ولا أُعرَّف فيها بغير حاجة.',
    'I agree to photographs of what is needed of my condition, for my medical file and follow-up. They are not published or used for teaching or publicity without a further written consent.',
  ),
  starter(
    'refusal',
    'إقرار برفض العلاج',
    'Refusal of treatment',
    'أقر بأن الطبيب شرح لي العلاج المقترح وفائدته وما قد يترتب على رفضه من مخاطر، وأنني أرفضه باختياري. أعلم أن لي أن أعود وأطلبه في أي وقت، وأن رفضي لا يمنع عني الرعاية الأخرى.',
    'The doctor explained the proposed treatment, its benefit and the risks of declining it, and I decline it by my own choice. I may ask for it again at any time, and other care is not withheld from me.',
  ),
  starter(
    'other',
    'إقرار موافقة',
    'Consent form',
    'شُرح لي ما هو مذكور في هذا الإقرار، وأتيحت لي فرصة السؤال، وأوافق عليه باختياري.',
    'What is written in this form was explained to me, I could ask questions, and I agree by my own choice.',
  ),
];
