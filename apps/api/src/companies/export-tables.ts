/**
 * What the full company export leaves out. Every table with a company id is exported unless it is
 * named here, so a new module is covered without anyone remembering to add it. A test reads the
 * schema and fails when a column that looks like a secret is not listed.
 */
export const EXCLUDED_TABLES: readonly string[] = [
  // The app role cannot read these.
  'jobs',
  'sessions',
  // Signing keys and tokens for the tax authority.
  'zatca_units',
  // Each person's own bell, not company data.
  'notifications',
  // Attached files: large, and the person has the originals. Their names are exported.
  'attachment_blobs',
];

export const EXCLUDED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  // Who on Trova's side did it and their private note, as on the subscription screen.
  subscription_events: ['reason', 'payment_ref', 'actor_id'],
  support_messages: ['author_id'],
  eta_connections: ['client_id_enc', 'client_secret_enc'],
  invitations: ['token_hash'],
  mkt_recipients: ['token_hash'],
  pos_sales: ['hash', 'signature'],
  pos_refused_sales: ['hash', 'signature'],
  shop_orders: ['key_hash'],
  clinic_call_displays: ['token_hash'],
  re_tenant_links: ['token_hash'],
  sc_guardian_links: ['token_hash'],
  restaurant_tables: ['qr_token'],
  // Pictures: large, and the person has the originals.
  site_images: ['bytes'],
  // The logo as a data URL: longer than a spreadsheet cell holds.
  tenants: ['logo'],
};

/** Rows that carry whole documents: fewer of them at a time. */
export const WIDE_TABLES: readonly string[] = [
  'einvoice_documents',
  'eta_documents',
  'pos_sales',
  'pos_refused_sales',
  'site_pages',
];
