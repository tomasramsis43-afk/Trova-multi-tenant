# ERD — مخطط العلاقات

> مسودة المرحلة A. التفاصيل الكاملة للأعمدة في [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md).

## 1. النواة والاشتراك

```mermaid
erDiagram
    TENANTS ||--o{ BRANCHES : has
    TENANTS ||--o{ MEMBERSHIPS : has
    USERS ||--o{ MEMBERSHIPS : joins
    MEMBERSHIPS ||--o{ MEMBERSHIP_ROLES : assigned
    ROLES ||--o{ MEMBERSHIP_ROLES : grants
    ROLES ||--o{ ROLE_PERMISSIONS : contains
    TENANTS ||--o{ SUBSCRIPTIONS : has
    PLANS ||--o{ SUBSCRIPTIONS : priced_by
    PLANS ||--o{ PLAN_MODULES : includes
    TENANTS ||--o{ TENANT_MODULES : enables
    TENANTS ||--o{ PAYMENT_ORDERS : pays
    PAYMENT_ORDERS ||--o{ PAYMENT_EVENTS : receives
    TENANTS ||--o{ EMPLOYEES : employs
    BRANCHES ||--o{ DEPARTMENTS : contains
```

## 2. المحاسبة

```mermaid
erDiagram
    TENANTS ||--o{ ACCOUNTS : owns
    ACCOUNTS ||--o{ ACCOUNTS : parent_of
    FISCAL_YEARS ||--o{ FISCAL_PERIODS : split_into
    FISCAL_PERIODS ||--o{ JOURNAL_ENTRIES : contains
    JOURNAL_ENTRIES ||--|{ JOURNAL_LINES : has
    ACCOUNTS ||--o{ JOURNAL_LINES : posted_to
    COST_CENTERS ||--o{ JOURNAL_LINES : tagged
    JOURNAL_ENTRIES ||--o| JOURNAL_ENTRIES : reverses
```

## 3. المخزون والبيع والشراء

```mermaid
erDiagram
    ITEMS ||--o{ STOCK_MOVES : moved
    WAREHOUSES ||--o{ STOCK_MOVES : at
    ITEMS ||--o{ FIFO_LAYERS : layered
    CUSTOMERS ||--o{ SALES_INVOICES : billed
    SALES_INVOICES ||--|{ SALES_INVOICE_LINES : has
    SALES_INVOICE_LINES }o--|| ITEMS : sells
    SALES_INVOICES ||--o| JOURNAL_ENTRIES : posts
    SALES_INVOICES ||--o{ STOCK_MOVES : issues
    SALES_INVOICES ||--o| EINVOICE_DOCUMENTS : reported_as
    SUPPLIERS ||--o{ PURCHASE_ORDERS : receives
    PURCHASE_ORDERS ||--o{ GOODS_RECEIPTS : fulfilled_by
    PURCHASE_ORDERS ||--o{ SUPPLIER_INVOICES : billed_by
    GOODS_RECEIPTS ||--o{ STOCK_MOVES : receives
    SUPPLIER_INVOICES ||--o| JOURNAL_ENTRIES : posts
```

## 4. الموافقات والأصول وPOS

```mermaid
erDiagram
    APPROVAL_POLICIES ||--|{ APPROVAL_LEVELS : defines
    APPROVAL_POLICIES ||--o{ APPROVAL_REQUESTS : applied
    APPROVAL_REQUESTS ||--o{ APPROVAL_ACTIONS : records
    ASSET_CATEGORIES ||--o{ ASSETS : groups
    ASSETS ||--o{ DEPRECIATION_LINES : depreciates
    DEPRECIATION_RUNS ||--|{ DEPRECIATION_LINES : contains
    BRANCHES ||--o{ POS_DEVICES : hosts
    POS_DEVICES ||--o{ POS_NUMBER_BLOCKS : reserves
    POS_DEVICES ||--o{ EINVOICE_DEVICES : registered_as
```
