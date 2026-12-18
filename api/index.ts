import '../server/env.ts';
import { createApp } from '../server/index.ts';
import { openNeonDb } from '../server/neonDb.ts';
import { dbHasBeginRequest } from '../server/db.ts';
import type { Db } from '../server/db.ts';

// Vercel serverless entrypoint: same Express app as local mode, backed by Neon.
// One warm instance caches the app + db; every request refreshes from Neon first
// (beginRequest) and persists through the normal write/journal calls.
let cached: Promise<{ app: Awaited<ReturnType<typeof createApp>>; db: Db }> | null = null;

async function getApp() {
  cached ??= (async () => {
    const db = await openNeonDb();
    const app = await createApp(db);
    return { app, db };
  })();
  return cached;
}

export default async function handler(req: any, res: any) {
  try {
    const { app, db } = await getApp();
    if (dbHasBeginRequest(db)) await db.beginRequest();
    return app(req, res);
  } catch (e) {
    // Never cache a failed startup: a rejected promise would poison every later request
    // in this warm instance. Reset so the next request retries with fresh env/code.
    cached = null;
    const detail = (e as Error)?.message ?? String(e);
    console.error('[api] failed to start:', e);
    if (!res.headersSent) res.status(500).json({ error: 'Server error', detail });
  }
}
