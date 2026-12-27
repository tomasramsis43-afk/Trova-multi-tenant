/** Error codes of the clinic API, in the words the user reads. */
export const CLINIC_ERRORS: Record<string, string> = {
  WALK_IN_TODAY: 'الحضور من غير موعد يكون ليوم النهارده.',
  SLOT_TAKEN: 'هذا الموعد محجوز لمريض آخر. اختر وقتًا غيره.',
  ALREADY_BOOKED: 'للمريض حجز قائم عند هذا الطبيب في اليوم نفسه.',
  BOOKING_STATUS: 'تغيّرت حالة الموعد. حدّث الصفحة وحاول مرة أخرى.',
  BOOKING_NOT_FOUND: 'الموعد غير موجود.',
  PROVIDER_INACTIVE: 'هذا الطبيب موقوف عن الحجز.',
  PROVIDER_NOT_FOUND: 'الطبيب غير موجود.',
  PATIENT_NOT_FOUND: 'ملف المريض غير موجود أو موقوف.',
  PATIENT_EXISTS: 'رقم الهوية مسجّل لمريض آخر. ابحث عنه بدل إضافته من جديد.',
  DEPARTMENT_EXISTS: 'يوجد قسم بهذا الاسم في الفرع.',
  DEPARTMENT_NOT_FOUND: 'القسم غير موجود أو موقوف.',
  DOCTOR_USER_TAKEN: 'هذا المستخدم مربوط بطبيب آخر.',
  MEMBER_NOT_FOUND: 'المستخدم غير موجود في الشركة.',
};
