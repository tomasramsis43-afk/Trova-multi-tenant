/**
 * What the full company export leaves out. Every table with a company id is exported unless it is
 * named here, so a new module is covered without anyone remembering to add it. A test reads the
 * schema and fails when a column that looks like a secret is not listed.
 */
export const EXCLUDED_TABLES: readonly string[] = [
  // The app role cannot read these.
  'jobs',
  'sessions',
  'depreciation_schedules',
  // Signing keys and tokens for the tax authority.
  'zatca_units',
  // Each person's own bell, not company data.
  'notifications',
];

export const EXCLUDED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  eta_connections: ['client_id_enc', 'client_secret_enc'],
  invitations: ['token_hash'],
  mkt_recipients: ['token_hash'],
  pos_sales: ['hash', 'signature'],
  pos_refused_sales: ['hash', 'signature'],
  shop_orders: ['key_hash'],
  // Pictures: large, and the person has the originals.
  site_images: ['bytes'],
};
