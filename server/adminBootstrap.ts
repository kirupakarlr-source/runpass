import crypto from 'node:crypto';
import type { Db } from './db.ts';
import { hashPassword } from './hashPool.ts';

/**
 * First-run admin bootstrap.
 *
 * On a fresh deployment (empty Neon DB, or a local DB with no admin yet) there is no way to
 * sign in — the seed script only ran locally. If ADMIN_USERNAME / ADMIN_PASSWORD are set,
 * ensure that admin exists:
 *  - missing user        -> created with the env password. On a local setup the usual desk accounts
 *                            (volunteer1/2, vendor1) are added once with it, so the desks work immediately.
 *                            Never on a hosted site: their passwords are in this public repository. (And never
 *                            on later starts: an account an admin removed stays removed.)
 *  - existing user       -> untouched (env password is NOT forced over a changed password)
 *  - username taken by a different role -> left alone, warning logged
 *
 * Env vars: ADMIN_USERNAME (alias ADMIN_USER) and ADMIN_PASSWORD (aliases ADMIN_PASS,
 * ADMIN_PWD). Read once at startup; remove them after first boot if you prefer — the account
 * persists in the DB from then on.
 */
export async function ensureBootstrapAdmin(db: Db): Promise<void> {
  const username = (process.env.ADMIN_USERNAME || process.env.ADMIN_USER || '').trim().toLowerCase();
  const password = (process.env.ADMIN_PASSWORD || process.env.ADMIN_PASS || process.env.ADMIN_PWD || '').trim();
  // Presence-only diagnostics (never log values): visible in Vercel Logs to confirm env wiring.
  const rawUser = process.env.ADMIN_USERNAME ?? process.env.ADMIN_USER;
  const rawPass = process.env.ADMIN_PASSWORD ?? process.env.ADMIN_PASS ?? process.env.ADMIN_PWD;
  console.log(`[bootstrap] env check: username=${username || '(unset)'} password=${password ? `set (${password.length} chars)` : '(unset)'} [raw keys seen: ${['ADMIN_USERNAME','ADMIN_USER','ADMIN_PASSWORD','ADMIN_PASS','ADMIN_PWD'].filter((k) => process.env[k] !== undefined).join(',') || 'none'}]`);
  if (!username || !password) return;
  if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
    console.warn(`[bootstrap] ADMIN_USERNAME "${username}" is not a valid username (3–32 chars, a–z 0–9 . _ -) – skipped`);
    return;
  }
  if (password.length < 8) {
    console.warn('[bootstrap] ADMIN_PASSWORD must be at least 8 characters – skipped');
    return;
  }
  const existing = db.data.users.find((u) => u.username === username);
  if (existing && existing.role !== 'admin') {
    console.warn(`[bootstrap] "${username}" already exists as a ${existing.role} – not touching it`);
    return;
  }
  if (existing) return;
  db.data.users.push({ id: crypto.randomUUID(), username, passwordHash: await hashPassword(password, 10), role: 'admin' });
  console.log(`[bootstrap] admin "${username}" created`);
  if (process.env.VERCEL) { // public site: the admin makes the desk accounts, with their own passwords
    await db.write();
    return;
  }
  const seed: Array<[string, string, 'volunteer' | 'vendor']> = [
    ['volunteer1', 'volunteer123', 'volunteer'],
    ['volunteer2', 'volunteer123', 'volunteer'],
    ['vendor1', 'vendor123', 'vendor'],
  ];
  for (const [name, pw, role] of seed) {
    if (!db.data.users.some((u) => u.username === name)) {
      db.data.users.push({ id: crypto.randomUUID(), username: name, passwordHash: await hashPassword(pw, 10), role, disabled: false });
    }
  }
  await db.write();
}
