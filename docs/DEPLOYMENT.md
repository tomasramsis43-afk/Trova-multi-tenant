# DEPLOYMENT — النشر

## 0. النشر الحالي (تجريبي، 2026-12-21)

- الواجهة على Vercel (`apps/web`، أمر البناء يبني `@trova/money` ثم `@trova/web`). المتغيرات: `API_ORIGIN` و`NEXT_PUBLIC_SENTRY_DSN`. واختياري `NEXT_PUBLIC_ENGLISH_UI=0` (وقت البناء) لإخفاء الإنجليزية، و`SITE_ORIGIN` (وقت البناء) عنوان الموقع العام اللي بيظهر على `/` للزوار (`apps/web/site-origin.ts`).
- الخادم على Render: البناء `pnpm install --prod=false --filter '@trova/api...'` ثم بناء `money` و`db` و`api` ثم `migrate:deploy`، وفي الآخر مسح `node_modules` و`pnpm install --prod --ignore-scripts --filter '@trova/api...'`، لأن حجم الملفات بيأخر صحيان الخادم من النوم. التشغيل `env -u DIRECT_DATABASE_URL node apps/api/dist/server.mjs` عشان عملية الخادم ماتشوفش حساب مالك الجداول.
- المتغيرات على Render: `NODE_ENV` و`NODE_VERSION` و`API_PORT` و`DATABASE_URL` و`DIRECT_DATABASE_URL` و`FIELD_ENCRYPTION_KEY` و`RESEND_API_KEY` و`MAIL_FROM` و`WEB_ORIGIN` و`SENTRY_DSN`. واختياري: `MARKETING_EMAILS_PER_DAY` و`MARKETING_PLATFORM_PER_DAY` (حدود بريد الحملات، 50 للشركة و60 للكل افتراضيًا)، و`ZATCA_ENVIRONMENTS` (فاضي = الربط مع هيئة الزكاة مقفول على الخادم كله)، و`ETA_ENVIRONMENTS` (نفس الفكرة للمصلحة المصرية، والمدعوم `preprod` فقط، ومعه `NODE_EXTRA_CA_CERTS` لمسار شهادة الجذر الخاصة ببيئتهم التجريبية). و`GOOGLE_CLIENT_ID` و`GOOGLE_CLIENT_SECRET` (الدخول بحساب Google؛ لو واحد فاضي الميزة مقفولة). ولتشغيله: OAuth client من نوع Web application في Google Cloud Console، وعنوان الرجوع فيه `<WEB_ORIGIN>/v1/auth/google/callback` بالحرف. ومتغيرات Paymob (`PAYMOB_*`) اختيارية: فاضية = الدفع بالبطاقة مقفول (`docs/PAYMENT_SYSTEM.md` قسم 8).
- `PROXY_SHARED_SECRET`: نفس القيمة (32 حرف عشوائي على الأقل) على Vercel وRender.
- لا يوجد بيئة staging لسه، والنشر من `main` مباشرة (الخطة المستقبلية في الأقسام التالية).

## 1. البيئات

| البيئة | الواجهة | الخادم | القاعدة | البيانات |
|---|---|---|---|---|
| Development | محلي | محلي | Neon branch `dev` أو Postgres محلي | وهمية |
| Testing (CI) | — | داخل CI | Postgres في حاوية CI | تُنشأ وتُمسح لكل تشغيل |
| Staging | Preview | Render | Neon branch `staging` | وهمية/مجهّلة |
| Production | Cloudflare **[مقترح]** | Render | Neon `main` | حقيقية |

**ممنوع** استخدام قاعدة الإنتاج في أي اختبار. ممنوع نسخ بيانات إنتاج غير مجهّلة لأي بيئة.

## 2. حقائق الاستضافة (تم التحقق 2026-12-20)

**Render المجاني** ([render.com/docs/free](https://render.com/docs/free)):
- ينام بعد 15 دقيقة بدون طلبات؛ الاستيقاظ ~دقيقة.
- 750 ساعة مجانية لكل workspace شهريًا، ولو خلصت كل الخدمات المجانية تتوقف حتى الشهر التالي.
- ملفات النظام تُمسح مع كل إعادة تشغيل؛ مثيل واحد فقط.
- Postgres المجاني ينتهي بعد 30 يوم وبدون نسخ احتياطي — **لن يُستخدم**.

**Neon** ([neon.com/pricing](https://neon.com/pricing)):
- Free: 100 CU-hours/مشروع، 1 GB تخزين لكل مشروع، Autosuspend بعد 5 دقائق، نافذة استرجاع 6 ساعات.
- Launch: دفع حسب الاستخدام، نافذة استرجاع حتى 7 أيام.
- Scale: نافذة حتى 30 يوم، Autosuspend قابل للتعطيل.
- المناطق: لا توجد منطقة في الشرق الأوسط؛ الأقرب Frankfurt.

## 3. خط النشر (CI/CD)

1. Pull Request ← lint + typecheck + unit + integration + اختبارات العزل والصلاحيات + secret scan + audit.
2. الدمج في `main` ← نشر تلقائي على Staging + تشغيل migrations على فرع staging + E2E.
3. الإنتاج ← **يدوي** بإنشاء Tag `vX.Y.Z` بعد نجاح Staging (شرط في الخطة: لا نشر تلقائي للإنتاج).
4. Migrations الإنتاج: فرع Neon مؤقت من الإنتاج ← تجربة الـ migration عليه ← ثم التطبيق على الإنتاج. Migrations متوافقة للخلف دائمًا (expand/contract).

## 4. متغيرات البيئة

`.env.example` في المستودع بالأسماء فقط. القيم في Render/Cloudflare. أمثلة: `DATABASE_URL` (pooled)، `DIRECT_DATABASE_URL` (migrations)، `FIELD_ENCRYPTION_KEY`، `PAYMOB_*`، `META_WA_*`، `SMTP_*`/`RESEND_API_KEY`، `SENTRY_DSN`.

## 5. Health Checks

`/health/live` (العملية شغالة) و`/health/ready` (القاعدة متاحة + migrations محدثة). Render يستخدم `ready`.

## 6. الدومين وHTTPS **[مفتوح: الدومين لم يُشترَ]**

HTTPS تلقائي من Render وCloudflare. DNS على Cloudflare.

## 7. التحويل للمدفوع

**[قرار المالك]** عند أول عميل يدفع. **[مقترح]** عند أول عميل **تجريبي** حقيقي، لأن الخادم النائم (دقيقة استيقاظ) والاسترجاع 6 ساعات لا يناسبان عميلًا حقيقيًا.

تكلفة تقديرية في [RISKS.md](RISKS.md).
