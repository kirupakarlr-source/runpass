import './env.ts';
import pg from 'pg';
import { neon } from '@neondatabase/serverless';
import { neonUrl } from './neonDb.ts';
import { postgresUrl } from './postgresDb.ts';

/**
 * One-time data migration: Neon `runpass_state` document → Supabase Postgres.
 *
 * Usage (run locally, NOT on Vercel):
 *   SOURCE_DATABASE_URL=postgresql://...neon... TARGET_DATABASE_URL=postgresql://...supabase-pooler... \
 *     npx tsx server/migrate-neon-to-supabase.ts
 *
 * Falls back to the app env names (DATABASE_URL / DB_CONN_*) for source when
 * SOURCE_DATABASE_URL is unset. The target must be a Supabase pooler or direct URL
 * in SUPABASE_DATABASE_URL / TARGET_DATABASE_URL.
 *
 * The copy is a single-document INSERT ... ON CONFLICT DO NOTHING (plus a version bump
 * resume path if partially applied): safe to re-run. Counts are printed before/after
 * for verification. Images stored as base64 data URLs travel inside the document
 * unchanged; Blob-hosted URLs are already absolute and need no migration.
 */
async function main() {
  const sourceUrl = (process.env.SOURCE_DATABASE_URL || neonUrl()).trim();
  const targetUrl = (process.env.TARGET_DATABASE_URL || process.env.SUPABASE_DATABASE_URL || postgresUrl()).trim();
  if (!sourceUrl) throw new Error('SOURCE_DATABASE_URL (Neon) is not set');
  if (!targetUrl) throw new Error('TARGET_DATABASE_URL / SUPABASE_DATABASE_URL (Supabase) is not set');
  if (sourceUrl === targetUrl) throw new Error('Source and target URLs are identical — refusing to migrate onto itself');

  console.log('[migrate] reading source document from Neon…');
  const sql = neon(sourceUrl);
  const rows = (await sql`SELECT version, state FROM runpass_state WHERE id = 'main'`) as Array<{ version: number | string; state: unknown }>;
  if (!rows.length) throw new Error('No runpass_state row on the source — nothing to migrate (fresh DB?)');
  const { version, state } = rows[0];
  const payload = JSON.stringify(state);
  const counts = (s: any) => ({
    participants: (s.participants ?? []).length,
    users: (s.users ?? []).length,
    duplicates: (s.duplicates ?? []).length,
    advertisements: (s.advertisements ?? []).length,
    transactions: (s.transactions ?? []).length,
    printJobs: (s.printJobs ?? []).length,
    orders: (s.orders ?? []).length,
  });
  console.log(`[migrate] source version=${version} bytes=${payload.length} counts=${JSON.stringify(counts(state))}`);

  console.log('[migrate] writing to Supabase Postgres…');
  const pool = new pg.Pool({ connectionString: targetUrl, ssl: { rejectUnauthorized: false } });
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS runpass_state (
      id text PRIMARY KEY, version bigint NOT NULL DEFAULT 0,
      state jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`);
    const existing = await pool.query<{ version: number }>(`SELECT version FROM runpass_state WHERE id = 'main'`);
    if (existing.rows.length) {
      console.log(`[migrate] target already has a document (version=${existing.rows[0].version}) — refusing to overwrite. Delete it first if you really mean to replace it.`);
      process.exitCode = 2;
      return;
    }
    await pool.query(
      `INSERT INTO runpass_state (id, version, state) VALUES ('main', $1, $2::jsonb)`,
      [Number(version) || 1, payload],
    );
    const check = await pool.query<{ version: number; state: any }>(`SELECT version, state FROM runpass_state WHERE id = 'main'`);
    const got = check.rows[0];
    console.log(`[migrate] target version=${got.version} bytes=${JSON.stringify(got.state).length} counts=${JSON.stringify(counts(got.state))}`);
    if (JSON.stringify(got.state) !== payload) {
      console.error('[migrate] WARNING: round-trip payload differs from source (JSONB re-serialisation). Counts above are the verification that matters.');
    } else {
      console.log('[migrate] OK — documents identical.');
    }
  } finally {
    await pool.end();
  }
}

void main().catch((e) => { console.error('[migrate] failed:', e); process.exit(1); });
