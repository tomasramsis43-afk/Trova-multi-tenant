# DATABASE_SCHEMA — مسودة مخطط قاعدة البيانات

> **حالة:** مسودة للمرحلة A. المخطط النهائي يُكتب في Prisma في المرحلة B/C ويُراجع مقابل هذه الوثيقة.

## 1. قواعد عامة

| القاعدة | التفاصيل |
|---|---|
| المعرفات | `uuid` (v7 مرتب زمنيًا) لكل الجداول |
| الشركة | كل جدول بيانات عميل فيه `tenant_id uuid not null` + فهرس يبدأ به |
| المبالغ | `numeric(19,4)` للمبالغ، `numeric(19,6)` لأسعار الصرف وتكلفة الوحدة، `numeric(19,4)` للكميات. **لا Float.** |
| العملة | `char(3)` بكود ISO 4217 بجوار كل مبلغ |
| الوقت | `timestamptz` بالتوقيت العالمي؛ العرض حسب منطقة الشركة |
| التواريخ المحاسبية | `date` (ميلادي فقط) |
| الحذف | لا حذف فعلي للمستندات المرحّلة؛ `status` + مستندات عكسية |
| التدقيق | `created_at`, `created_by`, `updated_at`, `updated_by`, `version` (Optimistic Locking) |
| RLS | مفعّل على كل جدول فيه `tenant_id` |

## 2. الجداول الأساسية حسب الوحدة

### tenancy / identity / authz
- `tenants` (id, legal_name, trade_name, country_code, base_currency, timezone, default_locale, vat_number, cr_number, sector, status, cell, created_at)
- `branches` (id, tenant_id, code, name_ar, name_en, address, vat_branch_settings, is_active)
- `departments` (id, tenant_id, branch_id?, name_ar, name_en, parent_id)
- `users` (id, email, phone, password_hash[argon2id], mfa_secret_enc, email_verified_at, status, locale[ar|en, null = لم يختر]) — مستخدم عالمي
- `memberships` (id, tenant_id, user_id, status, invited_by, joined_at) — ربط المستخدم بالشركة
- `sessions` (id, user_id, tenant_id, device_label, ip_hash, user_agent, created_at, last_seen_at, revoked_at)
- `roles` (id, tenant_id?, key, name_ar, name_en, is_system)
- `permissions` (key مثل `sales.invoice.approve`, module_id)
- `role_permissions` (role_id, permission_key)
- `membership_roles` (membership_id, role_id, scope_type[tenant|branch|department], scope_id)
- `abac_policies` (id, tenant_id, permission_key, condition_json)
- `employees` (id, tenant_id, membership_id?, code, name, department_id, branch_id, title, status)

### modules-registry / billing
- `modules` (id, key, name_ar, name_en, version, depends_on[], status[available|beta|planned])
- `plans` (id, key[starter|professional|enterprise], country_code, currency, base_price, per_user_price, included_users, billing_period, is_active, effective_from)
- `plan_modules` (plan_id, module_key, is_included, addon_price)
- `subscriptions` (id, tenant_id, plan_id, status[trialing|active|past_due|suspended|cancelled|pending_deletion|deleted], trial_ends_at, current_period_end, users_limit, activated_by[payment|manual], manual_reference)
- `tenant_modules` (tenant_id, module_key, enabled, enabled_at)
- `payment_orders` (id, tenant_id, amount, currency, provider, provider_order_id, status, idempotency_key)
- `payment_events` (id, provider, provider_event_id UNIQUE, payload_json, signature_valid, processed_at)
- `trial_fingerprints` (id, kind[email_domain|phone|vat|cr|device], value_hash, tenant_id)

### accounting
- `accounts` (id, tenant_id, code, name_ar, name_en, type[asset|liability|equity|revenue|expense], parent_id, is_postable, currency?, is_control[ar|ap|inventory|...])
- `cost_centers` (id, tenant_id, code, name, parent_id)
- `fiscal_years`, `fiscal_periods` (id, tenant_id, start_date, end_date, status[open|soft_closed|closed])
- `journal_entries` (id, tenant_id, number, date, period_id, source_type, source_id, status[draft|posted|reversed], posted_at, posted_by, reversal_of?, idempotency_key UNIQUE per tenant)
- `journal_lines` (id, entry_id, tenant_id, account_id, debit, credit, currency, fx_rate, debit_base, credit_base, cost_center_id?, party_type?, party_id?, description)
  - **قيد قاعدة بيانات:** `CHECK (debit >= 0 AND credit >= 0 AND NOT (debit > 0 AND credit > 0))`
  - **قيد التوازن:** Constraint Trigger مؤجل (`DEFERRABLE INITIALLY DEFERRED`) يتحقق إن مجموع `debit_base = credit_base` لكل قيد مرحّل عند نهاية المعاملة.
- `cash_boxes`, `bank_accounts` (مرتبطة بحساب في الدليل)
- `receipts`, `payments` (سندات القبض والصرف)
- `fx_rates` (tenant_id?, from, to, date, rate, source[auto|manual])

### numbering
- `number_sequences` (tenant_id, branch_id, doc_type, fiscal_year, prefix, next_value) — PK مركب، يُحجز بـ `UPDATE ... RETURNING` داخل المعاملة
- `pos_payment_methods` (id, tenant_id, name, account_id, is_active): لا تُحذف، تُوقف فقط
- `pos_settings` (tenant_id, cash_difference_account_id)
- `pos_sales.non_cash`: الجزء غير النقدي من الإجمالي. `pos_shifts.difference_entry_id` و`difference_error`: قيد فرق الصندوق أو سبب عدم ترحيله
- `pos_number_blocks` (id, tenant_id, device_id, doc_type, range_start, range_end, consumed_upto, status)

### inventory
- `items` (id, tenant_id, sku, barcode[], name_ar, name_en, category_id, base_uom_id, type[stock|service|non_stock], track_serial, track_batch, reorder_level)
- `uoms`, `item_uom_conversions`
- `warehouses` (id, tenant_id, branch_id, code, name)
- `stock_moves` (id, tenant_id, item_id, warehouse_id, qty (موجب/سالب), unit_cost, total_cost, source_type, source_id, batch_id?, serial_id?, moved_at) — **سجل لا يُعدَّل**
- `stock_balances` (tenant_id, item_id, warehouse_id, qty_on_hand, avg_cost, version) — مشتق ويُعاد بناؤه من stock_moves
- `fifo_layers` (id, tenant_id, item_id, warehouse_id, qty_remaining, unit_cost, received_at)
- `batches`, `serials`, `stock_counts`, `stock_count_lines`
- `tenant_settings.costing_method` (weighted_average|fifo) + `costing_locked_at`

### sales / purchasing (نفس النمط)
- `customers`, `suppliers` (مع حساب تحكم وحد ائتمان)
- `quotations`, `sales_orders`, `sales_invoices`, `sales_returns` + `_lines`
- `purchase_requests`, `supplier_quotes`, `purchase_orders`, `goods_receipts`, `supplier_invoices`, `purchase_returns` + `_lines`
- كل مستند: `number`, `status`, `currency`, `fx_rate`, `subtotal`, `discount_total`, `tax_total`, `grand_total`, `journal_entry_id`

### crm
- `crm_stages` (name, position): مراحل كل شركة
- `crm_leads` (title، بيانات التواصل، stage_id, status[open|won|lost], expected_value, owner_id, customer_id?, lost_reason)
- `crm_activities` (lead_id, kind[call|meeting|message|task|note], summary, due_date, done_at)
- `sales_orders.lead_id`: الفرصة اللي صدر لها عرض السعر

### restaurant
- `restaurant_areas` (branch_id, name, position)، `restaurant_tables` (area_id, name, seats, is_active)، `restaurant_stations`: الصالة ومحطات المطبخ
- `restaurant_menu_sections`، `restaurant_menu_items` (item_id من الأصناف، section_id, station_id?)، `restaurant_option_groups` (min/max)، `restaurant_options` (item_id? للإضافة المدفوعة)، `restaurant_menu_item_groups`، `restaurant_sold_out` (لكل فرع)
- `restaurant_orders` (branch_id, day, number، kind[dine_in|takeaway|delivery]، table_id?، status[open|paid|cancelled]): طلب مفتوح واحد لكل طاولة
- `restaurant_order_lines` (id من العميل، item_id، options، qty، paid_qty، status[new|sent|preparing|ready|served|cancelled]): بدون مبالغ، الدفع بفاتورة كاشير عادية تحدد السطور

### manufacturing
- `mfg_recipes` (item_id وحيد لكل شركة، output_qty، labour_cost، overhead_cost، is_active)، `mfg_recipe_lines` (item_id، qty بالوحدة unit، factor محفوظ من item_units، waste_pct). النوع من الصنف نفسه: مخزني = يُنتج بأمر إنتاج، غير مخزني = يُستهلك عند البيع
- `mfg_orders` (number، branch_id، item_id، recipe_id لقطة بدون FK، status[planned|in_progress|done|cancelled|reversed]، warehouse_id للخامات، output_warehouse_id، labour_cost، overhead_cost، wip_amount، produced_qty، scrap_qty، material_cost، product_cost)
- `mfg_order_materials` (المخطط)، `mfg_order_consumption` (صافي المنصرف لكل صنف ودفعة بتكلفته)، `mfg_order_outputs` (سطور الاستلام)
- `supplier_payments` (`currency, fx_amount`) و`supplier_payment_allocations` (`fx_amount`): سداد بعملة أجنبية فقط. `amount` يبقى بعملة الشركة (النقدية في السند، والقيمة المسددة من الدين في التخصيص، وقد تكون صفرًا في تخصيص أجنبي)
- `sales_receipts` (`currency, fx_amount`) و`sales_receipt_allocations` (`fx_amount`): قبض بعملة أجنبية فقط، بنفس معنى أعمدة سداد المورد
- `sales_credit_notes` (`currency, fx_rate, fx_net_total, fx_tax_total, fx_total, settled_base`) و`sales_credit_note_lines` (`fx_net, fx_tax`): إشعار فاتورة أجنبية. `settled_base` القيمة الأساسية المخصومة من دين العميل لو تختلف عن `total` (فاضي = الإجمالي)
- `fx_settings` (realized_account_id): صف لكل شركة، حساب فروق الصرف المحققة
- `purchase_invoices` (`currency, fx_rate, fx_net_total, fx_tax_total, fx_total`) و`purchase_invoice_lines` (`fx_unit_price, fx_discount, fx_net, fx_tax`): فاتورة بعملة أجنبية فقط، كلها أو ولا واحد (CHECK)
- `sales_invoices` (`currency, fx_rate, fx_net_total, fx_tax_total, fx_total`) و`sales_invoice_lines` (`fx_unit_price, fx_discount, fx_net, fx_tax`): فاتورة بيع بعملة أجنبية فقط، كلها أو ولا واحد (CHECK)
- `purchase_returns` (`currency, fx_rate, fx_net_total, fx_tax_total, fx_total, settled_base`) و`purchase_return_lines` (`fx_net, fx_tax`): مرتجع فاتورة أجنبية. `settled_base` القيمة الأساسية المخصومة من دين المورد لو تختلف عن `total` (فاضي = الإجمالي)
- `mfg_settings` (wip_account_id، absorbed_account_id، variance_account_id): صف لكل شركة
- أنواع حركة المخزون الجديدة: `production_out`، `production_return`، `production_in`، `production_undo`
- قيود الأمر: `journal_entries.source_type = 'manufacturing.order'` و`source_id` الأمر، و`purpose` = الخطوة (start|finish|cancel|reverse)

### maintenance
- `maint_equipment` (code وحيد لكل شركة، branch_id، asset_id اختياري للأصل الثابت، responsible_id، is_active)
- `maint_plans` (equipment_id، every وunit[day|week|month|year]، starts_on، next_due، lead_days، from_completion، last_done_on). ‏RLS مفعّل من غير FORCE عشان `maintenance_sweep()` تشوف كل الشركات وتضيف مهمة يومية لكل شركة عندها موعد
- `maint_orders` (number، kind[corrective|preventive]، status[open|in_progress|done|cancelled]، plan_id وplan_due للدورية، down_from وdown_to، labour_cost وexternal_cost للمتابعة فقط). أمر مفتوح واحد لكل خطة بفهرس جزئي
- `maint_part_issues` و`maint_part_lines` (كل صرف بسطوره وتكلفته، returned_on عند الإرجاع)، و`maint_settings` (parts_account_id)
- القيود: `journal_entries.source_type = 'maintenance.parts'` و`source_id` الصرف، و`purpose` = main أو reverse

### website / shop
- `sites` (صف لكل شركة، slug وحيد على كل الشركات، published). الدالة `site_tenant(slug)` ‏SECURITY DEFINER ترجّع الشركة للموقع المنشور فقط
- `site_pages`، و`site_messages` (رسائل الزوار)، و`site_images` (bytes بحد 300 كيلوبايت)
- `shop_settings` (warehouse_id، طرق الدفع، is_open)، و`shop_delivery_methods` (الرسوم قبل الضريبة)، و`shop_categories`، و`shop_products` (صنف المخزون في المتجر)، و`shop_product_images`
- `shop_orders` (number لكل شركة، status[new|accepted|shipped|delivered|cancelled]، مفتاح متابعة سري) و`shop_order_lines`. لا تحرّك فلوسًا ولا مخزونًا؛ القبول ينشئ أمر بيع عادي

### projects
- `projects` (code, name, customer_id?, manager_id?, status[active|on_hold|done|cancelled], start_date?, due_date?, contract_value?, budget?, hourly_cost?, cost_center_id): لكل مشروع مركز تكلفة خاص به، وأرقامه من `journal_lines` على المركز ده
- `project_milestones` (name, due_date?, amount?, reached_at?)، و`project_tasks` (milestone_id?, title, status[todo|doing|review|done], high_priority, assignee_id?, due_date?, estimated_minutes?)
- `project_time` (task_id?, user_id, date, minutes): بحد أقصى 24 ساعة للشخص في اليوم
- `project_id?` على `sales_orders` و`sales_invoices` و`purchase_orders` و`purchase_invoices` و`stock_adjustments`

### hr / payroll
- `employees` (code, branch_id, cost_center_id?, hire_date, end_date?, end_reason?, contract_type, annual_leave_days?, opening_leave_days/date): بدون أي مبالغ
- `employee_leaves` (type[annual|sick|maternity|other_paid|unpaid], start_date, end_date, days, pay_percent?): بدون نسبة = درجات المرض النظامية في السعودية
- `employee_pay` (insurance_scheme, insured_wage?, raised_tax_exemption, pay_method, bank_name, iban)
- `employee_salaries` (effective_from, basic, housing, transport, other): كل زيادة صف جديد
- `employee_loans` (amount, installment, start_month, journal_entry_id, reversal_entry_id?)
- `payroll_settings`: حسابات الترحيل، صف لكل شركة
- `payroll_runs` (kind[monthly|settlement], branch_id, month, status, number, journal_entry_id): مسير الفرع في الشهر، أو التصفية النهائية
- `payroll_slips` (run_id, employee_id, month, live، المدخلات اليدوية، والإجماليات)، و`payroll_slip_items` (side[earning|deduction|employer], kind, amount, loan_id?)
- `payroll_payments`: كل عملية صرف بقيدها

### fixed-assets
- `asset_categories` (طريقة الإهلاك الافتراضية، العمر، الحسابات)
- `assets` (id, tenant_id, code, category_id, acquisition_date, cost, salvage_value, useful_life_months, method, status)
- `depreciation_runs`, `depreciation_lines` (العكس يحتفظ بالسطور بعلامة `reversed`، وسطر حيّ واحد لكل أصل وشهر)
- `depreciation_schedules` (صف لكل شركة: مفعّل، آخر شهر اكتمل، سبب التوقف)

### approvals
- `approval_policies` (id, tenant_id, doc_type, condition_json, is_active)
- `approval_levels` (policy_id, level, approver_type[user|role|manager], approver_id, min_approvals)
- `approval_requests`, `approval_actions`, `approval_delegations`

### einvoice
- `integrations` (tenant_id, provider, enabled, changed_by, changed_at) — مفتاح كل تكامل لكل شركة، متوقف لحد ما يتشغل
- `integration_calls` — سطر لكل اتصال خارجي (العملية، المستند، النتيجة، المدة) بدون المحتوى أو أي سر. إضافة فقط
- `zatca_units` — وحدة إصدار (EGS) للشركة: البيئة، الشهادة، المفتاح والبيانات السرية مشفرة، وآخر عداد وHash. وحدة نشطة واحدة لكل شركة
- `einvoice_documents` (invoice_id أو credit_note_id، uuid، counter، previous_hash، hash، xml، cleared_xml، qr، problems، status[pending|blocked|signed|failed|cleared|reported|rejected]). القاعدة تمنع تغيير الموقّع أو رد الهيئة أو حذفهما. المرفوض يفضل محفوظًا وإعادة إصداره سطر جديد
- `eta_connections` — ربط الشركة بالمنظومة المصرية: البيئة، رقم التسجيل، كود النشاط، وبيانات الدخول مشفرة. سطر واحد لكل شركة
- `eta_documents` (invoice_id أو credit_note_id، body، tried_at، uuid، submission_id، problems، status[pending|blocked|built|failed|submitted|valid|invalid]). القاعدة تمنع تغيير المرسل أو نتيجة المصلحة أو حذفهما
- أكواد المصلحة المصرية: `items.eta_code_type/eta_code/eta_unit` و`tax_codes.eta_subtype` و`branches.eta_code`

### platform
- `audit_logs` (id, tenant_id?, actor_id, actor_type[user|owner|system], action, entity, entity_id, before_json, after_json, ip_hash, at) — append-only
- `outbox_events` (id, tenant_id, type, payload, created_at, dispatched_at, attempts)
- `idempotency_keys` (tenant_id, key, request_hash, response_json, created_at)
- `support_tickets`, `support_messages`
- `notification_channels` (tenant_id, kind[email|whatsapp], config_enc)
- `import_jobs`, `import_mappings`
- `deletion_schedule` (tenant_id, scheduled_for, warnings_sent[])

### التسويق

- `mkt_campaigns` (channel, status, subject, body, audience, scheduled_at, paused_reason)
- `mkt_recipients` (campaign_id, address, status, sent_at, claimed_at, token_hash) — قائمة المستلمين بتتثبت وقت الإرسال
- `mkt_optouts` (tenant_id, channel, address, source) — كل إرسال بيحترمها

## 3. مفتوح

- مفاتيح ZATCA الخاصة: مشفرة في القاعدة بـ `FIELD_ENCRYPTION_KEY`. الانتقال لـ KMS مدفوع **[مفتوح]**
- تقسيم `stock_moves` و`journal_lines` (Partitioning) عند تجاوز الملايين — ليس في البداية.
