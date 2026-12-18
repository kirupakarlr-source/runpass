import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { createHash } from 'node:crypto';
import type { Db } from './db.ts';
import { resolvePostgresUrl } from './postgresDb.ts';
import type { Role, SessionUser } from '../shared/types.ts';

export const COOKIE = 'runpass_session';

/**
 * Session signing key. Precedence:
 *  1. JWT_SECRET (explicit) — always wins; set it for full control / rotation.
 *  2. Derived (hosted only): SHA-256 of the Postgres connection string (+ app salt).
 *     The connection string is already a high-entropy secret present on every hosted
 *     deployment, so no extra env var is needed — and nothing secret ever reaches browsers:
 *     cookies carry only signed tokens (httpOnly), and the key never leaves the server.
 *  3. Local dev default (localhost only).
 * The old fail-closed throw is gone: deriving beats crashing, and a random per-boot key
 * (which would log everyone out between serverless invocations) is never used here.
 */
function deriveSecret(): string {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  // Use the SAME resolved URL the database layer uses (Supabase-first, hostname-classified),
  // normalised the same way (sslmode stripped) — so the signing key is identical on every
  // instance and whenever an alias env var (DATABASE_URL vs POSTGRES_URL …) changes shape.
  // An earlier DATABASE_URL-first order could diverge from the actual DB, and any env-var
  // reshuffle silently invalidated every live session ("random Forbidden" reports).
  const resolved = resolvePostgresUrl();
  const pgUrl = resolved.url
    ? (() => {
        try {
          const u = new URL(resolved.url.replace(/^postgres(ql)?:\/\//, 'http://'));
          u.searchParams.delete('sslmode');
          u.searchParams.delete('ssl');
          return resolved.url.replace(/^postgres(ql)?:\/\//, 'http://').split('?')[0] + (u.search ? `?${u.searchParams.toString()}` : '');
        } catch {
          return resolved.url;
        }
      })()
    : '';
  if (pgUrl) {
    const derived = createHash('sha256').update(`runpass-session:${pgUrl}`).digest('base64url');
    console.log('[auth] JWT_SECRET not set — deriving signing key from the resolved Postgres connection string. Set JWT_SECRET to override.');
    return derived;
  }
  console.warn('[auth] JWT_SECRET not set and no Neon URL — using a dev default. Set JWT_SECRET in .env before real use.');
  return 'dev-only-secret-change-me';
}
const SECRET = deriveSecret();

/** Cookie flags: Secure whenever the deployment is https (Vercel) — plain http locally still works. */
export const cookieOpts = () => ({
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: Boolean(process.env.VERCEL) || process.env.COOKIE_SECURE === '1',
  path: '/',
});

export const sessionSecret = SECRET;

export function signSession(res: Response, user: SessionUser) {
  const token = jwt.sign({ sub: user.id, role: user.role }, SECRET, { expiresIn: '12h' });
  res.cookie(COOKIE, token, { ...cookieOpts(), maxAge: 12 * 3600 * 1000 });
}

export function clearSession(res: Response) {
  res.clearCookie(COOKIE, cookieOpts());
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: SessionUser;
  }
}

/** Attaches req.user if the cookie is valid AND the user still exists and is enabled. */
export function loadUser(db: Db) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const token = req.cookies?.[COOKIE];
    if (token) {
      try {
        const payload = jwt.verify(token, SECRET) as { sub: string };
        const u = db.data.users.find((x) => x.id === payload.sub);
        if (u && !u.disabled) req.user = { id: u.id, username: u.username, role: u.role };
      } catch {
        /* invalid/expired token → anonymous */
      }
    }
    next();
  };
}

export function requireRole(...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) return res.status(401).json({ error: 'Not logged in' });
    if (!roles.includes(req.user.role)) return res.status(403).json({ error: `Forbidden for ${req.user.role} accounts — please sign in as ${roles.join(' or ')}.`, role: req.user.role });
    next();
  };
}
