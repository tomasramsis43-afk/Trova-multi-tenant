# Trova

منصة ERP سحابية متعددة الشركات والوحدات (Multi-Tenant Modular ERP SaaS) للسوق السعودي والمصري.

> **الحالة: المرحلة D (المحاسبة) بعد اكتمال النواة.** وثائق التأسيس في [docs/](docs/)، والقرارات المعتمدة في [docs/DECISIONS_FOR_APPROVAL.md](docs/DECISIONS_FOR_APPROVAL.md).

**الخطة كاملة في ملف واحد:** [PLAN.md](PLAN.md)

## الهيكل

| المسار | المحتوى |
|---|---|
| `apps/api` | الخادم (NestJS): فحوص الصحة، اتصال قاعدة البيانات بسياق الشركة |
| `apps/web` | الواجهة (Next.js): هيكل بالألوان المعتمدة، والشاشات بعد اعتماد النموذج |
| `packages/db` | مخطط Prisma، الـ migrations، عزل الشركات بـ RLS واختباراته |
| `packages/money` | حسابات المبالغ بدون Float، الضريبة، التوزيع، التقريب |
| `docs/` | وثائق المرحلة A |

## التشغيل المحلي

المتطلبات: Node 22، pnpm 10، Postgres 16.

```bash
pnpm install
cp .env.example .env        # واملأ القيم
pnpm build                  # يولّد Prisma client أولًا
pnpm --filter @trova/db migrate:deploy
pnpm test                   # يحتاج TEST_DATABASE_ADMIN_URL لسوبر يوزر Postgres محلي
```

## قواعد ثابتة

- لا أسرار في Git. القيم الحقيقية في متغيرات البيئة فقط.
- لا Float للمبالغ: استخدم `@trova/money`.
- أي وصول لبيانات شركة يمر بـ `withTenant` / `PrismaService.forTenant`.
- أي جدول شركة جديد لازم له سياسة RLS واختبار عزل.
- لا نشر للإنتاج إلا بـ Tag يدوي بعد نجاح Staging.
