# ARCHITECTURE — المعمارية

## 1. الشكل العام

```
                       ┌──────────────────────────┐
  موقع Trova (Vercel) ─►│  Public API: plans, signup│
                       └────────────┬─────────────┘
                                    │
  المتصفح ─► Next.js (app.<domain>) ─► NestJS API (api.<domain>) ─► PostgreSQL (Neon)
  جهاز POS ─► PWA + IndexedDB ──sync──┘          │
                                                  ├─► Jobs (pg-boss) ─► ZATCA / ETA / WhatsApp / Email
                                                  ├─► Object Storage (مرفقات، PDF، XML)
                                                  └─► Payment Provider (Paymob) ◄── Webhooks
  Print Agent محلي ◄── الطباعة الصامتة
```

## 2. القرارات الأساسية

| # | القرار | السبب |
|---|---|---|
| A1 | Modular Monolith في NestJS | فريق صغير؛ حدود واضحة بدون تكلفة Microservices |
| A2 | Monorepo بـ pnpm workspaces | مشاركة الأنواع والـ DTOs بين الواجهة والخادم |
| A3 | قاعدة بيانات واحدة، جداول مشتركة، عمود `tenant_id` + Postgres RLS | أرخص وأبسط لعملاء 5–50 مستخدم؛ RLS كخط دفاع ثاني |
| A4 | منطق الأعمال في الخادم فقط | شرط في الخطة الأصلية |
| A5 | القيود المحاسبية داخل نفس معاملة المستند | منع البيانات الجزئية |
| A6 | Outbox للآثار الجانبية | ضمان وصول الأحداث بدون فقد |
| A7 | Cells إقليمية قابلة للنسخ | الاستضافة داخل السعودية عند الطلب |
| A8 | PWA لنقطة البيع | قرار المالك: ويب فقط + بدون إنترنت |

## 3. هيكل المستودع المقترح

```
JENOVA/
├── apps/
│   ├── web/            # Next.js: تطبيق العميل
│   ├── pos/            # PWA نقطة البيع (أو داخل web كمسار منفصل)
│   ├── owner/          # لوحة المالك (تطبيق منفصل ودومين منفصل)
│   ├── api/            # NestJS
│   └── print-agent/    # وكيل الطباعة المحلي (لاحقًا)
├── packages/
│   ├── contracts/      # DTOs وأنواع OpenAPI المشتركة
│   ├── money/          # حسابات Decimal والتقريب
│   ├── i18n/           # الترجمات
│   ├── ui/             # مكونات الواجهة
│   └── einvoice/       # بناء وتوقيع XML لـ ZATCA وJSON لـ ETA
├── prisma/             # المخطط والـ migrations
└── docs/
```

## 4. وحدات الخادم (NestJS Modules)

| الوحدة | المسؤولية | تعتمد على |
|---|---|---|
| `tenancy` | سياق الشركة، RLS، الفروع | — |
| `identity` | المستخدمون، الجلسات، MFA، الدعوات | tenancy |
| `authz` | الأدوار والصلاحيات وABAC | identity |
| `modules-registry` | الوحدات وتبعياتها وتفعيلها حسب الاشتراك | tenancy |
| `billing` | الباقات، الاشتراكات، التجربة، الدفع | modules-registry |
| `approvals` | محرك الموافقات | authz |
| `notifications` | بريد، WhatsApp، داخل التطبيق | — |
| `accounting` | الحسابات، القيود، الفترات، التقارير | tenancy |
| `inventory` | الأصناف، المستودعات، الحركات، التكلفة | accounting |
| `sales` / `purchasing` | الدورات التجارية | inventory, accounting |
| `fixed-assets` | الأصول والإهلاك | accounting |
| `pos` | الجلسات، المزامنة، نطاقات الأرقام | sales |
| `einvoice-sa` / `einvoice-eg` | ZATCA / ETA | sales |
| `fx` | أسعار الصرف | — |
| `import` | استيراد Excel والترحيل | كل الوحدات |
| `owner` | لوحة المالك | billing |
| `audit` | سجل التدقيق | — |

**قاعدة الحدود:** وحدة لا تقرأ جداول وحدة أخرى مباشرة؛ تستدعي خدمتها العامة (Public Service). يُفرض ذلك بقاعدة lint على الاستيراد.

## 5. Multi-Tenancy

التفاصيل في [MULTI_TENANCY.md](MULTI_TENANCY.md). الخلاصة: `tenant_id` في كل جدول عميل + Prisma Extension يضيف الشرط تلقائيًا + RLS في Postgres عبر `SET LOCAL app.tenant_id` داخل كل معاملة.

## 6. النشر الإقليمي (Cells)

- **Cell افتراضية:** الخادم على Render وقاعدة البيانات على Neon، الاثنين في Frankfurt (أقرب منطقة متاحة في Neon للشرق الأوسط؛ لا توجد منطقة شرق أوسط في Neon حتى 2026-12-20).
- **Cell سعودية (عند الطلب):** نفس الحاويات على مزود داخل المملكة **[مفتوح: المزود]**.
- **دليل توجيه (Directory):** جدول صغير مركزي يحدد `tenant_id → cell` ولا يحتوي بيانات شخصية. صفحة الدخول تسأل الدليل ثم توجه المستخدم.
- **[مفتوح]** قانون 151 المصري قد يستلزم ترخيص نقل أو Cell داخل مصر. انظر [COMPLIANCE.md](COMPLIANCE.md).

## 7. الدومينات **[مفتوح: الدومين لم يُشترَ]**

| المضيف | الاستخدام |
|---|---|
| `www.<trova-domain>/jenova` | صفحة المنتج على موقع Trova |
| `app.<jenova-domain>` | تطبيق العميل |
| `pos.<jenova-domain>` | PWA نقطة البيع (أو مسار داخل app) |
| `api.<jenova-domain>` | الخادم |
| `owner.<jenova-domain>` | لوحة المالك (خلف IP allowlist + MFA) |
| `status.<jenova-domain>` | صفحة حالة الخدمة |

## 8. الاستضافة أثناء التطوير **[مقترح، غير معتمد]**

- الواجهة على Cloudflare (Next.js عبر محول OpenNext لـ Cloudflare **[يُتحقق منه في المرحلة B]**).
- الخادم على Render المجاني (ينام بعد 15 دقيقة، والاستيقاظ ~دقيقة). ping من صفحة الدخول يوقظه.
- ساعات Render المجانية (750/شهر) مشتركة مع خدمات المالك الأخرى (المستشفى وغيره) — خطر نفادها.
- لا keep-alive دائم على المجاني: يستهلك الساعات ويُبقي Neon شغال.

## 9. المهام الخلفية

pg-boss على نفس قاعدة البيانات في البداية (بدون Redis). مهام: إرسال الفوترة الإلكترونية، الإشعارات، الإهلاك الشهري، أسعار الصرف اليومية، حذف البيانات بعد 90 يوم، النسخ الاحتياطي الخارجي.

## 10. التخزين

Object Storage متوافق مع S3 **[مفتوح: Cloudflare R2 مقترح لعدم وجود رسوم خروج]**. مسار كل ملف يبدأ بـ `tenant_id/`، والوصول بروابط موقعة قصيرة العمر.

## 11. المراقبة

- أخطاء: Sentry (المالك عنده Sentry متصل).
- سجلات منظمة JSON مع `tenant_id` و`request_id` بدون بيانات شخصية.
- Health checks: `/health/live` و`/health/ready` (يتحقق من القاعدة).
