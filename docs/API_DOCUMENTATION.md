# API_DOCUMENTATION — اتفاقيات الـ API

> التوثيق التفصيلي لكل Endpoint يُولّد آليًا من NestJS إلى OpenAPI 3.1 ويُنشر على `/docs` في بيئات غير الإنتاج. هذه الوثيقة تحدد الاتفاقيات.

## 1. الأساسيات

- REST + JSON، المسار يبدأ بـ `/v1`.
- أسماء الحقول `camelCase`. المبالغ **نصوص** عشرية (`"1250.5000"`) وليست أرقام JSON، لتجنب فقد الدقة.
- التواريخ ISO 8601: `date` للتواريخ المحاسبية، `date-time` بالتوقيت العالمي للأوقات.
- اللغة عبر `Accept-Language: ar|en`؛ الأسماء ثنائية اللغة تُرجع الحقلين `nameAr`, `nameEn`.

## 2. المجموعات

| البادئة | الجمهور | المصادقة |
|---|---|---|
| `/v1/public/*` | موقع Trova والزوار | بدون (مع rate limit) |
| `/v1/public/sites/:slug/*` | زوار مواقع الشركات ومتاجرها | بدون (الشركة من عنوان الموقع المنشور، مع rate limit) |
| `/v1/auth/*` | الكل | — |
| `/v1/*` | تطبيق العميل | جلسة + CSRF |
| `/v1/pos/*` | أجهزة POS | توكن جهاز |
| `/v1/webhooks/*` | مزودو الدفع وMeta | توقيع المزود |
| `/v1/owner/*` | لوحة المالك | جلسة مالك + MFA + IP allowlist |

## 3. الأخطاء

Problem Details (RFC 9457):
```json
{ "type": "https://errors.<trova-domain>/stock/insufficient", "title": "Insufficient stock",
  "status": 409, "code": "STOCK_INSUFFICIENT", "detail": "...", "traceId": "..." }
```
`code` ثابت ويُترجم في الواجهة. لا تفاصيل داخلية في الإنتاج.

## 4. Idempotency

كل `POST` ينشئ مستندًا ماليًا أو دفعًا يقبل `Idempotency-Key`. نفس المفتاح بنفس الجسم ← نفس الرد المخزن؛ بجسم مختلف ← 422.

## 5. التزامن

كل مورد قابل للتعديل يرجع `version`؛ التعديل يرسل `If-Match: <version>`؛ التعارض ← 409.

## 6. التصفح

Cursor-based: `?limit=50&cursor=...`، حد أقصى 200. الفلاتر `filter[field]=value`، الترتيب `sort=-date`.

## 7. Public API لموقع Trova

| Endpoint | الوصف |
|---|---|
| `GET /v1/public/plans?country=SA` | الباقات والأسعار الحالية (من القاعدة، ليست ثابتة) |
| `GET /v1/public/modules` | الوحدات وحالتها (available/beta/planned) |
| `POST /v1/public/leads` | تسجيل اهتمام (اختياري) |

انظر [TROVA_WEBSITE_INTEGRATION.md](TROVA_WEBSITE_INTEGRATION.md).

## التسويق

`/v1/marketing/campaigns` (قائمة وإنشاء وتعديل وحذف)، و`/:id/send` (الآن أو `scheduledAt`)، و`/:id/cancel`، و`/:id/resume`، و`/:id/test`، و`/:id/recipients`، وروابط واتساب `/:id/recipients/:recipientId/whatsapp` و`/sent`. و`/v1/marketing/audience` و`/v1/marketing/optouts`. وبدون دخول: `GET|POST /v1/public/unsubscribe/:token`.

## 8. الإصدارات

تغيير كاسر ← `/v2`. الحقول الجديدة إضافية وغير كاسرة.
