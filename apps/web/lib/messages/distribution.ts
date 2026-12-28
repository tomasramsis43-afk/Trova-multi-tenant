/** Error codes of the distribution API, in the words the user reads. */
export const DISTRIBUTION_ERRORS: Record<string, string> = {
  REP_EXISTS: 'فيه مندوب بنفس الاسم.',
  REP_USER_TAKEN: 'هذا المستخدم مربوط بمندوب آخر.',
  REP_NOT_FOUND: 'المندوب غير موجود أو موقوف.',
  NOT_A_REP: 'حسابك مش مربوط بمندوب. اطلب من المشرف يربطه.',
  ROUTE_EXISTS: 'فيه خط سير بنفس الاسم.',
  ROUTE_NOT_FOUND: 'خط السير غير موجود.',
  CUSTOMER_NOT_FOUND: 'العميل غير موجود.',
  CUSTOMER_REPEATED: 'العميل متكرر في خط السير.',
  CUSTOMER_NOT_ON_ROUTE: 'العميل ده مش في خط سيرك.',
  MEMBER_NOT_FOUND: 'المستخدم غير موجود في الشركة.',
  BRANCH_NOT_FOUND: 'الفرع غير موجود أو موقوف.',
};
