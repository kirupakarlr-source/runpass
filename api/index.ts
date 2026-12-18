import '../server/env.ts';
import { createApp } from '../server/index.ts';
import { openPostgresDb, resolvePostgresUrl } from '../server/postgresDb.ts';
import { dbHasBeginRequest } from '../server/db.ts';
import { ensureBootstrapAdmin } from '../server/adminBootstrap.ts';
import type { Db } from '../server/db.ts';

// Vercel serverless entrypoint: same Express app as local mode, backed by Supabase Postgres.
// One warm instance caches the app + db; every request refreshes from Neon first
// (beginRequest) and persists through the normal write/journal calls.
let cached: Promise<{ app: Awaited<ReturnType<typeof createApp>>; db: Db }> | null = null;

async function getApp() {
  cached ??= (async () => {
    const db = await openPostgresDb();
    const app = await createApp(db);
    return { app, db };
  })();
  return cached;
}

export default async function handler(req: any, res: any) {
  try {
    const { app, db } = await getApp();
    if (dbHasBeginRequest(db)) await db.beginRequest();
    // Self-healing bootstrap: if a stale instance ever overwrote the admin away, recreate it.
    await ensureBootstrapAdmin(db).catch((e) => console.error('[bootstrap] failed:', e));
    return app(req, res);
  } catch (e) {
    // Never cache a failed startup: a rejected promise would poison every later request
    // in this warm instance. Reset so the next request retries with fresh env/code.
    cached = null;
    const detail = (e as Error)?.message ?? String(e);
    console.error('[api] failed to start:', e);
    if (!res.headersSent) {
      const quota = /402|exceeded the quota/i.test(detail);
      const resolved = resolvePostgresUrl();
      const where = resolved.provider !== 'none' ? ` [db: ${resolved.provider} via ${resolved.source}]` : '';
      res.status(quota ? 503 : 500).json(quota
        ? { error: 'Database quota exceeded. Check your Supabase project usage/plan, then retry.', detail: detail + where }
        : { error: 'Server error', detail: detail + where });
    }
  }
}
