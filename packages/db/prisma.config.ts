import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// Migrations always run over the direct (non-pooled) connection as the `migrator` role.
// `prisma generate` needs no database, so the URL is optional here; `migrate` fails
// clearly without it.
const url = process.env.DIRECT_DATABASE_URL;

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  ...(url ? { datasource: { url } } : {}),
});
