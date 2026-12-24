// Puts the compiled API in one file (dist/server.mjs): loading thousands of small files is
// most of the start-up time on the small host. Runs after tsc, which keeps the decorator metadata.
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

await build({
  absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
  entryPoints: ['dist/main.js'],
  outfile: 'dist/server.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  // Native code, Sentry, and optional packages Nest and pg only load when installed.
  external: [
    '@node-rs/argon2',
    '@nestjs/microservices*',
    '@nestjs/websockets*',
    'class-transformer*',
    'class-validator',
    'pg-native',
    '@sentry/*',
  ],
  // The CommonJS dependencies inside the bundle still call require().
  banner: {
    js: "import{createRequire as __c}from'module';const require=__c(import.meta.url);",
  },
  // Nest and the logs use class names.
  keepNames: true,
  logLevel: 'warning',
});
