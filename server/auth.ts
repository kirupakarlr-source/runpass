import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { createHash } from 'node:crypto';
import type { Db } from './db.ts';
import { resolvePostgresUrl } from './postgresDb.ts';
import type { Role, SessionUser } from '../shared/types.ts';

/** Legacy shared cookie (pre per-portal cookies) — still honoured as a fallback so existing
 *  sign-ins survive the migration, and cleared whenever a portal signs in/out. */
export const COOKIE = 'runpass_session';

/**
 * One session cookie PER PORTAL. Admin, volunteer and vendor used to share a single cookie,
 * so signing into any portal in a browser silently logged the others out (and background
 * refreshes on the other portals' tabs started 403-ing). With separate cookies a browser can
 * hold an admin, a volunteer and a vendor session at once — different tabs, same system.
 */
export const PORTAL_COOKIES: Record<Role, string> = {
  admin: 'runpass_admin',
  volunteer: 'runpass_volunteer',
  vendor: 'runpass_vendor',
};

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
  const token = jwt.sign({ sub: user.id, role: user.role, v: user.sessionVersion ?? 0 }, SECRET, { expiresIn: '12h' });
  res.cookie(PORTAL_COOKIES[user.role], token, { ...cookieOpts(), maxAge: 12 * 3600 * 1000 });
  res.clearCookie(COOKIE, cookieOpts()); // migrate off the legacy shared cookie
}

/** Clear one portal's cookie (other portals stay signed in), or all of them when no role is given. */
export function clearSession(res: Response, role?: Role) {
  res.clearCookie(COOKIE, cookieOpts());
  if (role && PORTAL_COOKIES[role]) res.clearCookie(PORTAL_COOKIES[role], cookieOpts());
  else for (const name of Object.values(PORTAL_COOKIES)) res.clearCookie(name, cookieOpts());
}

/**
 * The signed-in user a token belongs to. Valid signature AND user exists/enabled AND the token's
 * version matches the user's current sessionVersion — logout (and password change) bump that
 * version, so every outstanding token for the user dies immediately, even if a copy of the
 * cookie survives somewhere. Tokens issued before versioning carry no `v` and count as v0.
 */
function userFromToken(db: Db, token: string | undefined): SessionUser | undefined {
  if (!token) return undefined;
  try {
    const payload = jwt.verify(token, SECRET) as { sub: string; v?: number };
    const u = db.data.users.find((x) => x.id === payload.sub);
    if (!u || u.disabled || (u.sessionVersion ?? 0) !== (payload.v ?? 0)) return undefined;
    return { id: u.id, username: u.username, role: u.role, sessionVersion: u.sessionVersion ?? 0 };
  } catch {
    return undefined; // invalid/expired token → anonymous
  }
}

/** Every portal identity this browser carries (admin + volunteer + vendor at once is normal now). */
export function identitiesFrom(req: Request, db: Db): Partial<Record<Role, SessionUser>> {
  const out: Partial<Record<Role, SessionUser>> = {};
  for (const role of ['admin', 'volunteer', 'vendor'] as Role[]) {
    const u = userFromToken(db, req.cookies?.[PORTAL_COOKIES[role]]);
    if (u && u.role === role) out[role] = u;
  }
  const legacy = userFromToken(db, req.cookies?.[COOKIE]); // pre-migration sign-ins keep working
  if (legacy && !out[legacy.role]) out[legacy.role] = legacy;
  return out;
}

/** Which portal's session a path belongs to (drives identity choice when several exist). */
function portalForPath(p: string): Role | undefined {
  if (p.startsWith('/api/vendor')) return 'vendor';
  if (p.startsWith('/api/admin')) return 'admin';
  if (p.startsWith('/api/scan')) return 'volunteer'; // also covers /api/scan-points (admin fallback below)
  return undefined;
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: SessionUser;
  }
}

/**
 * Attaches req.user: the identity for this path's portal when the browser carries several
 * (e.g. admin + vendor tabs at once), else any signed-in portal's identity — so a wrong-portal
 * caller still gets a precise 403 from requireRole instead of a misleading 401.
 */
export function loadUser(db: Db) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const ids = identitiesFrom(req, db);
    const preferred = portalForPath(req.path);
    req.user = (preferred ? ids[preferred] : undefined) ?? ids.admin ?? ids.volunteer ?? ids.vendor;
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
