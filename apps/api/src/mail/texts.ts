import type { PrismaService } from '../database/prisma.service.js';
import { mailHtml } from './layout.js';

export type Locale = 'ar' | 'en';
type Mail = { subject: string; text: string; html: string };

/** The language the account chose; undefined when there is no account or no choice. */
export async function userLocale(
  prisma: PrismaService,
  email: string,
): Promise<Locale | undefined> {
  const rows = await prisma.client.$queryRaw<{ locale: Locale | null }[]>`
    SELECT auth_user_locale(${email}) AS locale`;
  return rows[0]?.locale ?? undefined;
}

/** `origin` is WEB_ORIGIN, where the logo is served from. */
export function verificationMail(locale: Locale = 'ar', origin: string, link: string): Mail {
  const ar = locale === 'ar';
  const closing = ar
    ? 'إن لم تسجّل في تروفا، فتجاهل هذه الرسالة.'
    : 'If you did not sign up for Trova, ignore this message.';
  return {
    subject: ar ? 'تأكيد بريدك في Trova' : 'Confirm your email on Trova',
    text: ar
      ? `مرحبًا،\n\nلتأكيد بريدك في Trova افتح هذا الرابط خلال 24 ساعة:\n${link}\n\n${closing}`
      : `Hello,\n\nTo confirm your email on Trova, open this link within 24 hours:\n${link}\n\n${closing}`,
    html: mailHtml({
      locale,
      origin,
      heading: ar ? 'أكّد بريدك لتبدأ' : 'Confirm your email to start',
      body: ar
        ? 'خطوة واحدة وتفتح حساب شركتك. الرابط صالح لمدة 24 ساعة.'
        : 'One more step to open your company account. The link is valid for 24 hours.',
      button: { label: ar ? 'تأكيد البريد' : 'Confirm email', url: link },
      closing,
    }),
  };
}

export function resetMail(locale: Locale = 'ar', origin: string, link: string): Mail {
  const ar = locale === 'ar';
  const closing = ar
    ? 'إن لم تطلب ذلك، فتجاهل هذه الرسالة، وستبقى كلمة المرور الحالية كما هي.'
    : 'If you did not ask for this, ignore this message and your password stays as it is.';
  return {
    subject: ar ? 'إعادة تعيين كلمة المرور في Trova' : 'Reset your Trova password',
    text: ar
      ? `مرحبًا،\n\nلتعيين كلمة مرور جديدة افتح هذا الرابط خلال 30 دقيقة:\n${link}\n\n${closing}`
      : `Hello,\n\nTo set a new password, open this link within 30 minutes:\n${link}\n\n${closing}`,
    html: mailHtml({
      locale,
      origin,
      heading: ar ? 'عيّن كلمة مرور جديدة' : 'Set a new password',
      body: ar ? 'الرابط صالح لمدة 30 دقيقة.' : 'The link is valid for 30 minutes.',
      button: { label: ar ? 'تعيين كلمة المرور' : 'Set new password', url: link },
      closing,
    }),
  };
}

export function invitationMail(
  locale: Locale = 'ar',
  origin: string,
  company: string,
  link: string,
): Mail {
  const ar = locale === 'ar';
  const invited = ar
    ? `تمت دعوتك للانضمام إلى ${company} على Trova.`
    : `You are invited to join ${company} on Trova.`;
  const closing = ar
    ? 'إن لم تكن تتوقع هذه الدعوة، فتجاهل هذه الرسالة.'
    : 'If you were not expecting this, ignore this message.';
  return {
    subject: ar
      ? `دعوة للانضمام إلى ${company} على Trova`
      : `Invitation to join ${company} on Trova`,
    text: ar
      ? `مرحبًا،\n\n${invited} الرابط صالح لمدة 7 أيام:\n${link}\n\n${closing}`
      : `Hello,\n\n${invited} The link is valid for 7 days:\n${link}\n\n${closing}`,
    html: mailHtml({
      locale,
      origin,
      heading: ar ? 'دعوة للانضمام' : 'You are invited',
      body: ar ? `${invited} الرابط صالح لمدة 7 أيام.` : `${invited} The link is valid for 7 days.`,
      button: { label: ar ? 'قبول الدعوة' : 'Accept invitation', url: link },
      closing,
    }),
  };
}
