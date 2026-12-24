import type { PrismaService } from '../database/prisma.service.js';

export type Locale = 'ar' | 'en';
type Mail = { subject: string; text: string };

/** The language the account chose; undefined when there is no account or no choice. */
export async function userLocale(
  prisma: PrismaService,
  email: string,
): Promise<Locale | undefined> {
  const rows = await prisma.client.$queryRaw<{ locale: Locale | null }[]>`
    SELECT auth_user_locale(${email}) AS locale`;
  return rows[0]?.locale ?? undefined;
}

export const verificationMail = (locale: Locale | undefined, link: string): Mail =>
  locale === 'en'
    ? {
        subject: 'Confirm your email on Trova',
        text: `Hello,\n\nTo confirm your email on Trova, open this link within 24 hours:\n${link}\n\nIf you did not sign up for Trova, ignore this message.`,
      }
    : {
        subject: 'تأكيد بريدك في Trova',
        text: `مرحبًا،\n\nلتأكيد بريدك في Trova افتح الرابط ده خلال 24 ساعة:\n${link}\n\nلو ما سجلتش في Trova، تجاهل الرسالة دي.`,
      };

export const resetMail = (locale: Locale | undefined, link: string): Mail =>
  locale === 'en'
    ? {
        subject: 'Reset your Trova password',
        text: `Hello,\n\nTo set a new password, open this link within 30 minutes:\n${link}\n\nIf you did not ask for this, ignore this message and your password stays as it is.`,
      }
    : {
        subject: 'إعادة تعيين كلمة السر في Trova',
        text: `مرحبًا،\n\nلتعيين كلمة سر جديدة افتح الرابط ده خلال 30 دقيقة:\n${link}\n\nلو ما طلبتش ده، تجاهل الرسالة، وكلمة السر الحالية هتفضل زي ما هي.`,
      };

export const invitationMail = (locale: Locale | undefined, company: string, link: string): Mail =>
  locale === 'en'
    ? {
        subject: `Invitation to join ${company} on Trova`,
        text: `Hello,\n\nYou are invited to join ${company} on Trova. The link is valid for 7 days:\n${link}\n\nIf you were not expecting this, ignore this message.`,
      }
    : {
        subject: `دعوة للانضمام إلى ${company} على Trova`,
        text: `مرحبًا،\n\nتمت دعوتك للانضمام إلى ${company} على Trova. الرابط صالح 7 أيام:\n${link}\n\nلو مش متوقع الدعوة دي، تجاهل الرسالة.`,
      };
