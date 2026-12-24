/** Error codes of the HR and payroll API, in the words the user reads. */
export const HR_ERRORS: Record<string, string> = {
  EMPLOYEE_NOT_FOUND: 'الموظف غير موجود أو حُذف.',
  EMPLOYEE_CODE_TAKEN: 'رقم الموظف مستخدم لموظف آخر.',
  EMPLOYEE_IN_USE: 'للموظف رواتب أو سلف مسجلة، فلا يُحذف. أنهِ خدمته بدلًا من ذلك.',
  EMPLOYEE_ENDED: 'خدمة الموظف منتهية بالفعل.',
  EMPLOYEE_ACTIVE: 'الموظف على رأس العمل. سجّل إنهاء خدمته أولًا.',
  EMPLOYEE_SETTLED: 'صدرت التصفية النهائية لهذا الموظف. احذفها أو اعكسها أولًا.',
  EMPLOYEE_ALREADY_PAID: 'للموظف رواتب سابقة، فلا يتغير تاريخ التعيين.',
  HIRED_AFTER_END: 'آخر يوم عمل لا يكون قبل تاريخ التعيين.',
  MONTH_ALREADY_PAID: 'الموظف موجود في مسير رواتب هذا الشهر. أزله منه أو اعكس المسير أولًا.',
  LEAVE_NOT_FOUND: 'الإجازة غير موجودة أو حُذفت.',
  LEAVE_OVERLAP: 'للموظف إجازة أخرى في هذه الأيام.',
  LEAVE_OUTSIDE_SERVICE: 'الإجازة خارج مدة خدمة الموظف.',
  LEAVE_DAYS_INVALID: 'عدد أيام الإجازة لا يزيد على أيام المدة المختارة.',
  COST_CENTER_NOT_FOUND: 'مركز التكلفة غير موجود أو موقوف.',
  PAYROLL_COUNTRY_UNSUPPORTED: 'الرواتب متاحة لشركات السعودية ومصر فقط.',
  PAYROLL_SETTINGS_MISSING: 'أكّد حسابات الرواتب من «حسابات الرواتب» قبل هذه الخطوة.',
  TAX_ACCOUNT_REQUIRED: 'اختر حساب ضريبة المرتبات المستحقة.',
  INSURANCE_SCHEME_INVALID: 'نظام التأمينات المختار لا يخص دولة الشركة.',
  BASIC_REQUIRED: 'الراتب الأساسي يجب أن يكون أكبر من صفر.',
  NO_SALARY: 'لم يُحدد راتب للموظف في هذا التاريخ.',
  SALARY_NOT_FOUND: 'الراتب غير موجود أو حُذف.',
  INSTALLMENT_INVALID: 'القسط أكبر من صفر ولا يزيد على مبلغ السلفة.',
  INSTALLMENT_BEFORE_LOAN: 'أول شهر للخصم لا يكون قبل تاريخ السلفة.',
  LOAN_NOT_FOUND: 'السلفة غير موجودة.',
  LOAN_REVERSED: 'السلفة معكوسة بالفعل.',
  LOAN_IN_PAYROLL: 'خُصم قسط من هذه السلفة في مسير رواتب، فلا تُعكس.',
  NOBODY_TO_PAY: 'لا يوجد من يُصرف له في هذا الفرع لهذا الشهر.',
  RUN_NOT_FOUND: 'المسير غير موجود أو حُذف.',
  RUN_PENDING: 'المسير بانتظار الموافقة. ألغِ الطلب أولًا إن أردت تعديله.',
  RUN_NOT_OPEN: 'المسير مرحّل ولا يُعدّل. يمكن عكسه ثم إنشاؤه من جديد.',
  RUN_NOT_POSTED: 'المسير غير مرحّل.',
  RUN_PAID: 'صُرفت رواتب من هذا المسير. اعكس الصرف أولًا.',
  LATER_PAYROLL: 'لأحد الموظفين مسير أحدث. ابدأ بالأحدث.',
  EARLIER_PAYROLL_OPEN: 'للموظف مسير سابق لم يُرحّل. رحّله أو احذفه قبل التصفية.',
  PAYROLL_STALE: 'تغيّرت بيانات منذ حساب المسير. اضغط «إعادة الحساب» وراجعه ثم رحّل.',
  NEGATIVE_NET: 'صافي أحد الموظفين بالسالب. راجع خصوماته أو أزله من المسير.',
  EMPTY_PAYROLL: 'لا توجد مبالغ في هذا المسير.',
  SLIP_NOT_FOUND: 'الموظف غير موجود في هذا المسير.',
  LAST_SLIP: 'هذا آخر موظف في المسير. احذف المسير بدلًا من ذلك.',
  SETTLEMENT_ONLY: 'مكافأة نهاية الخدمة وبدل الإجازات في التصفية النهائية فقط.',
  DATE_OUTSIDE_MONTH: 'تاريخ القيد يجب أن يكون داخل شهر المسير.',
  DATE_BEFORE_END: 'تاريخ التصفية لا يكون قبل آخر يوم عمل.',
  ALREADY_PAID: 'صُرفت هذه الرواتب من قبل. حدّث الصفحة.',
  PAYMENT_NOT_FOUND: 'عملية الصرف غير موجودة.',
  PAYMENT_REVERSED: 'عملية الصرف معكوسة بالفعل.',
  EOS_PROVISION_ACCOUNT_REQUIRED: 'اختر حساب مخصص نهاية الخدمة لتفعيل المخصص.',
  LOAN_REPAID: 'سُجّل سداد على هذه السلفة. اعكس السداد أولًا.',
  REPAYMENT_BEFORE_LOAN: 'تاريخ السداد لا يكون قبل تاريخ السلفة.',
  REPAYMENT_TOO_LARGE: 'المبلغ أكبر من المتبقي على السلفة.',
  LOAN_IN_PENDING_PAYROLL:
    'جزء من هذه السلفة في مسير بانتظار الموافقة. سدّد أقل، أو انتظر البت في المسير.',
  REPAYMENT_IN_PENDING_SETTLEMENT:
    'للموظف تصفية نهائية بانتظار الموافقة. انتظر البت فيها قبل عكس السداد.',
  REPAYMENT_NOT_FOUND: 'عملية السداد غير موجودة.',
  REPAYMENT_REVERSED: 'عملية السداد معكوسة بالفعل.',
};

/** Same codes as elsewhere, but about this module's screens. Kept out of the shared list. */
export const PAYROLL_WORDING: Record<string, string> = {
  ...HR_ERRORS,
  ACCOUNT_INVALID: 'أحد الحسابات المختارة موقوف أو من نوع لا يناسب هذا الاستخدام.',
  BRANCH_NOT_FOUND: 'الفرع غير موجود أو موقوف.',
};

export const SKIP_REASON: Record<string, string> = {
  in_other_run: 'موجود في مسير آخر لهذا الشهر',
  needs_settlement: 'انتهت خدمته هذا الشهر، وله تصفية نهائية',
  no_salary: 'لم يُحدد راتبه',
};

export const SLIP_WARNING: Record<string, string> = {
  DEDUCTIONS_OVER_HALF: 'الجزاءات والسلف أكثر من نصف الأجر، والنظام يضع حدًا للخصم.',
  LOANS_OVER_TENTH: 'قسط السلف أكثر من 10% من الأجر، ويحتاج موافقة الموظف كتابةً.',
  LOAN_NOT_COVERED: 'الأجر لا يكفي القسط كاملًا، والباقي ينتقل للشهر التالي.',
  NEGATIVE_NET: 'الصافي بالسالب. راجع الخصومات قبل الترحيل.',
  RATES_OUTDATED: 'حدود التأمينات لهذه السنة غير مسجلة بعد، والحساب على آخر حدود معروفة.',
};
