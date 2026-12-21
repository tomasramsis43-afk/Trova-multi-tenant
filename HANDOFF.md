# HANDOFF: سجل التسليم بين الجلسات

الغرض: أي جلسة جديدة (أو شخص جديد) تقدر تكمل من نفس النقطة بدون ما تسأل. يتحدّث بعد **كل خطوة** ويتدفع مع الكود.
**ممنوع** كتابة أي توكن أو سر في الملف ده أو في Git. التوكن بيتبعت في الجلسة بس، وبعد الانتهاء يُلغى من إعدادات GitHub (Settings > Developer settings > Tokens).

## طريقة الاستخدام

- **أول الجلسة:** ارفق لـ Claude الملف ده و`PLAN.md` والملفات اللي هتشتغل عليها، وقول له «كمّل من هنا».
- **آخر الجلسة:** قول له «لخص اللي عملناه بصيغة HANDOFF.md»، وضيف الملخص أول «السجل».
- اشتغل على branch منفصل وافتح Pull Request.
- الريبو عام: ممنوع تكتب هنا كلمات سر أو مفاتيح أو بيانات عملاء أو ثغرات لسه ما اتصلحتش.

## الحالة الحالية

- **D3 المخزون اكتمل واندمج في `main`** (PR #31 وPR #32)، وكل فحوصات GitHub Actions ناجحة.
- الدمج بعد كل خطوة (طلب صاحب المشروع).
- D4 المبيعات اكتمل في الخادم (الجدول تحت).
- D5 المشتريات بدأ: الموردين خلصوا (`/v1/purchases/suppliers`، PR #41 اندمج). فواتير الشراء خلصت (خطوة 2). سندات الصرف خلصت (خطوة 3). الجاي: مرتجعات الشراء.
- تحويل المخزون: `POST /v1/inventory/transfers` يرحّل فورًا (اندمج في PR #40). بدون مسودة أو ترقيم أو موافقات أو قائمة عرض لسه.
- هجرات `20261221100000` إلى `20261221200000` لم تُطبق على Neon.
- اختبارات قاعدة البيانات المحلية لازم تكون على توقيت UTC (`ALTER SYSTEM SET timezone='UTC'`)، وإلا يفشل اختبار استعادة كلمة المرور.

## خطوات D4

| # | الخطوة | الحالة |
|---|---|---|
| 1 | العملاء، رموز الضريبة، حسابات المبيعات. ومنع العكس اليدوي لقيود المستندات (`ENTRY_FROM_DOCUMENT`) | ✅ |
| 2 | فاتورة المبيعات: مسودة وترحيل (مخزون + قيد)، حد الائتمان، الموافقات. الفرع `feat/d4-invoices` | ✅ |
| 3 | الإشعار الدائن (مرتجع المبيعات). الفرع `feat/d4-credit-notes` | ✅ |
| 4 | سندات القبض وتخصيصها على الفواتير. الفرع `feat/d4-receipts`. مع عكس السند وتخصيص الدفعة المقدمة | ✅ |
| 5 | عروض الأسعار وأوامر البيع (بدون حجز مخزون، فوترة كاملة للأمر). الفرع `feat/d4-orders` | ✅ |

## خطوات D3c

| # | الخطوة | الحالة |
|---|---|---|
| 1 | وحدات القياس: جدول `item_units` و`GET/PUT /v1/inventory/items/:id/units` | ✅ |
| 2 | الجرد الفعلي: `/v1/inventory/counts`، تجميد الدفتري، العد بوحدة بديلة، الفروق تسوية مسودة تُرحّل بالمسار المعتاد. صلاحيات `inventory.counts.*` | ✅ |
| 3 | تقارير: تحت حد الطلب، الراكد، والتقييم بجانب رصيد حساب المخزون | ✅ |
| 4 | الدفعات (مع الصلاحية) والأرقام التسلسلية، في الاستلام والصرف والجرد، و`GET /v1/inventory/lots` | ✅ |

## سجل خطوات D3b

| # | الخطوة | الحالة | الكوميت/الملاحظة |
|---|---|---|---|
| 1 | قاعدة البيانات: جداول `stock_adjustments` و`stock_adjustment_lines`، RLS، قيود، منع تعديل المستند بعد الترحيل/الرفض | ✅ مدفوعة | ملف `packages/db/prisma/migrations/20261221100000_stock_adjustments/migration.sql`، نماذج في `schema.prisma`، اختبار `packages/db/test/stock-adjustments.test.ts` (5 ناجحة) |
| 2 | الخدمة `StockAdjustmentService` + `JournalService.postSystemEntry` + ربط الموافقات + الصلاحيات | ✅ مدفوعة | `apps/api/src/inventory/stock-adjustment.service.ts`، تصدير `JournalService`، صلاحيات `inventory.adjustments.*`، وإلغاء طلب الموافقة بيرجّع المستند مسودة (hook للحالة `cancelled`). typecheck وlint نظيفين و48 اختبار قديم ناجح. اختبارات الخدمة نفسها في الخطوة 4 |
| 3 | نقاط API: `GET/POST /v1/inventory/adjustments`، `GET/PUT/DELETE /:id`، `POST /:id/post` | ✅ مدفوعة | `apps/api/src/inventory/stock-adjustments.controller.ts`، مسجّل في `InventoryModule`. typecheck وlint نظيفين. لم تُختبر بعد (الخطوة 4) |
| 4 | اختبارات e2e (15) + تحديث `PLAN.md` و`docs/CHANGELOG.md` + فتح PR | ✅ مدفوعة | `apps/api/test/inventory-adjustments.e2e.test.ts`. النتيجة: API 114 ناجح، DB 25 ناجح، typecheck/eslint/prettier نظيفين. اندمج في PR #31 |

## تصميم الخطوة 2 (المعتمد للتنفيذ)

- المستند: نوعان `opening` (رصيد افتتاحي، كميات موجبة فقط وتكلفة إلزامية) و`adjustment` (سطر موجب = وارد بتكلفة إلزامية، سطر سالب = منصرف بتكلفة المحرك ويُرفض لو أُرسلت له تكلفة).
- الفرع يُؤخذ من المستودع، مش من العميل. لا تكرار لنفس الصنف داخل المستند. الأصناف لازم تكون مخزنية ونشطة.
- حساب المقابل (`offsetAccountId`): قابل للقيد، نشط، غير حساب رقابة. في الرصيد الافتتاحي لازم يكون `equity`.
- حساب المخزون: حساب الشركة اللي `control_kind = 'inventory'` (كود 1104 في القالب)، وإلا خطأ `NO_INVENTORY_ACCOUNT`.
- الترحيل داخل معاملة واحدة: حركات المخزون عبر `StockService.receive/issue` (`sourceType: 'stock_adjustment'`، مفتاح تكرار `adj:<id>:<lineNo>`) ثم قيد واحد:
  - وارد: مدين المخزون / دائن المقابل. منصرف: مدين المقابل / دائن المخزون.
  - قيمة صفرية إجمالية ← رفض `ZERO_VALUE_ADJUSTMENT`.
- القيد عبر دالة جديدة `JournalService.postSystemEntry` (مصدر `inventory.adjustment`، `allowControl: true`)، ويجب تصدير `JournalService` من `AccountingModule` واستيراد `AccountingModule` و`ApprovalsModule` في `InventoryModule`.
- الترقيم: جدول `number_sequences` بنوع `OPN` أو `ADJ`، الصيغة `PREFIX-فرع-سنة-000001`.
- الموافقات: نوع المستند `inventory.adjustment` (موجود في `doc-types.ts`). عند وجود سياسة تتحول الحالة `pending_approval`؛ وhook `onDecided` يرحّل عند الموافقة ويضع `rejected` عند الرفض.
- صلاحيات جديدة في `apps/api/src/authz/permissions.ts`: `inventory.adjustments.view` و`inventory.adjustments.create` و`inventory.adjustments.post`.

## ثغرات معروفة لازم تتقفل

1. ~~إلغاء طلب الموافقة~~ اتقفلت في الخطوة 2: `ApprovalsService.cancel` بقى يستدعي hook بحالة `cancelled`. لسه: القيود اليدوية (`accounting.journal`) بتتجاهل هذه الحالة، فالقيد يفضل مسودة معلّقة بعد الإلغاء. تحتاج مراجعة منفصلة.
2. الجرد الفعلي (Stocktake) والدفعات/التسلسلي ووحدات القياس والتقارير (تحت حد الطلب، الراكد): D3c لاحقًا.
3. شاشات الويب للمخزون: ضمن W4 بعد اكتمال الخادم، ولازم نموذج تفاعلي يُعرض على صاحب المشروع قبل بناء أي شاشة (قاعدة الخطة 2.4).

## إعداد البيئة لتشغيل الاختبارات (الجلسة السحابية)

- `npm i -g pnpm@10.28.0` ثم `pnpm install --frozen-lockfile`.
- بيئة Claude السحابية **لا تصل** إلى `binaries.prisma.sh`، فمحرك Prisma لا يتحمل. الحل المحلي فقط (لا يُرفع للمستودع):
  - توليد العميل: `PRISMA_SCHEMA_ENGINE_BINARY=/tmp/fake-engine pnpm exec prisma generate` (الملف سكربت فاضي تنفيذي)، ثم `pnpm exec tsc -p tsconfig.build.json` داخل `packages/db`، وبناء `packages/money`.
  - تطبيق الهجرات في قاعدة الاختبار: غلاف `pnpm` في `PATH` يستبدل `prisma migrate deploy` بتشغيل ملفات `migration.sql` بالترتيب عبر `psql`.
- Postgres 16 محلي: `apt-get install postgresql` ثم `initdb` وتشغيله على المنفذ 5433، والمتغير `TEST_DATABASE_ADMIN_URL=postgresql://postgres@localhost:5433/postgres`.
- على جهازك العادي كل ده مش لازم: `pnpm build` و`pnpm test` يشتغلوا عادي.
- أمر الاختبار: `pnpm --filter @trova/api exec vitest run test/<file>` (الاختبارات متتابعة، `fileParallelism: false`).
- الأساس قبل أي تغيير: `stock.test.ts` = 13 اختبار ناجح.

## طريقة الدفع

كل خطوة: فرع ميزة من `main`، كوميت واضح، push، PR، والدمج بعد نجاح كل الفحوصات. التوكن يُمرَّر للجلسة فقط ولا يُحفظ في `git config`.

## السجل

### 2026-12-21 (D5 خطوة 3: سندات الصرف)

- **اتعمل:** `/v1/purchases/payments`: سند صرف وقيد (ذمة المورد/الصندوق أو البنك)، تخصيص على الفواتير المفتوحة، دفعة مقدمة، عكس السند، ترقيم `PAY`، ومنع التكرار بـ `requestId`. بدون مسار موافقات (مثل سندات القبض).
- **تنبيه:** هجرة `20261221220000_supplier_payments` لم تُطبق على Neon.

### 2026-12-21 (D5 خطوة 2: فواتير الشراء)

- **اتعمل:** `PUT /v1/purchases/settings` (حساب المصروف للأصناف غير المخزنية)، و`/v1/purchases/invoices`: مسودة وترحيل (استلام مخزون + قيد + ضريبة مدخلات + ذمة المورد)، موافقات، ترقيم `PINV`، ومنع تكرار رقم فاتورة المورد.
- **حدود:** استلام مباشر بدون أمر شراء أو GRN، والضريبة كلها تعتبر قابلة للاسترداد، ورموز الضريبة تُدار من `/v1/sales/tax-codes`.
- **لسه ناقص:** مرتجعات الشراء، سندات الصرف.
- **تنبيه:** هجرة `20261221210000_purchase_invoices` لم تُطبق على Neon.

### 2026-12-21 (تحويل المخزون وبداية D5)

- **اتعمل:** `POST /v1/inventory/transfers` (PR #40، اندمج). وخطوة D5 رقم 1: الموردين `/v1/purchases/suppliers`، صلاحيات `purchases.suppliers.view/manage`، جدول `suppliers` بـ RLS.
- **الفحص المحلي:** API 136 وDB 25 ناجحين.
- **لسه ناقص:** حسابات ترحيل المشتريات، فواتير الشراء، المرتجعات، سندات الصرف. التحويل بدون مسودة أو ترقيم أو موافقات أو قائمة.
- **تنبيه:** هجرة `20261221200000_suppliers` لم تُطبق على Neon.

### 2026-12-21

- **اتعمل:** إضافة فحص CodeQL، وإضافة فحص Strix (تشغيل يدوي والتقرير مشفّر).
- **الملفات:** `.github/workflows/codeql.yml` و`.github/workflows/strix.yml`
- **لسه ناقص:** إضافة الـ secrets `LLM_API_KEY` و`REPORT_PASSWORD` قبل تشغيل Strix، ومراجعة تنبيهات Code scanning.
- **أفكار لاحقة:** اختبارات Playwright وقياس التغطية.
