import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { Db } from './db.ts';
import type { Role, SessionUser } from '../shared/types.ts';

export const COOKIE = 'runpass_session';
const SECRET = process.env.JWT_SECRET || 'dev-only-secret-change-me';
if (!process.env.JWT_SECRET) console.warn('[auth] JWT_SECRET not set – using a dev default. Set it in .env before real use.');

export function signSession(res: Response, user: SessionUser) {
  const token = jwt.sign({ sub: user.id, role: user.role }, SECRET, { expiresIn: '12h' });
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: false, maxAge: 12 * 3600 * 1000, path: '/' });
}

export function clearSession(res: Response) {
  res.clearCookie(COOKIE, { path: '/' });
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
    if (!roles.includes(req.user.role)) return res.status(403).json({ error: 'Forbidden' });
    next();
  };
}
