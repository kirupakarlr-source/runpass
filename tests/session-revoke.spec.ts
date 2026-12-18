import { test, expect, request as pwRequest } from '@playwright/test';
import { formFields } from './form.ts';

/** Logout must invalidate the token server-side (not just clear the browser cookie):
 *  a replayed pre-logout token must be rejected, the deletion Set-Cookie must be present,
 *  and a fresh login must work afterwards. Covers staff portals and runner sessions. */

const BASE = 'http://localhost:5180';
const tokenFrom = (setCookie: string | string[] | undefined, name: string): string => {
  const raw = Array.isArray(setCookie) ? setCookie.join('\n') : (setCookie ?? '');
  const m = raw.match(new RegExp(`${name}=([^;]+)`));
  return m?.[1] ?? '';
};
const replayCtx = (cookie: string) => pwRequest.newContext({ baseURL: BASE, extraHTTPHeaders: { Cookie: cookie } });

async function registerRunner(request: import('@playwright/test').APIRequestContext) {
  const id = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const phone = `9${id.slice(-9)}`;
  const reg = await request.post('/api/register', { data: { name: `Revoke ${id}`, phone, tshirtSize: 'M', ...formFields(phone) } });
  expect(reg.ok()).toBeTruthy();
  return reg.json() as Promise<{ barcode: string; username: string; password: string }>;
}

test('staff: admin logout deletes the cookie AND revokes the token (replay gets nothing)', async ({ request }) => {
  const loginRes = await request.post('/api/auth/login', { data: { username: 'admin', password: 'admin123', portal: 'admin' } });
  expect(loginRes.ok()).toBeTruthy();
  const token = tokenFrom(loginRes.headers()['set-cookie'], 'runpass_admin');
  expect(token.length).toBeGreaterThan(20);
  expect((await (await request.get('/api/auth/me?portal=admin')).json())?.role).toBe('admin');

  const out = await request.post('/api/auth/logout', { data: { portal: 'admin' } });
  expect(out.ok()).toBeTruthy();
  const cleared = String(out.headers()['set-cookie'] ?? '');
  expect(cleared).toContain('runpass_admin=;');
  expect(cleared.toLowerCase()).toContain('expires=thu, 01 jan 1970');
  expect(await (await request.get('/api/auth/me?portal=admin')).json()).toBeNull();

  const replay = await replayCtx(`runpass_admin=${token}`);
  expect(await (await replay.get('/api/auth/me?portal=admin')).json()).toBeNull(); // revoked, not just un-cookied
  expect((await replay.get('/api/admin/participants')).status()).toBe(401);
  await replay.dispose();

  // a fresh login issues a working token again
  expect((await request.post('/api/auth/login', { data: { username: 'admin', password: 'admin123', portal: 'admin' } })).ok()).toBeTruthy();
  expect((await (await request.get('/api/auth/me?portal=admin')).json())?.role).toBe('admin');
});

test('staff: volunteer token stops working for scans after volunteer logout', async ({ request }) => {
  const { barcode } = await registerRunner(request);
  const loginRes = await request.post('/api/auth/login', { data: { username: 'volunteer1', password: 'volunteer123', portal: 'volunteer' } });
  expect(loginRes.ok()).toBeTruthy();
  const token = tokenFrom(loginRes.headers()['set-cookie'], 'runpass_volunteer');
  expect(token.length).toBeGreaterThan(20);
  const scan = await (await request.post('/api/scan/tshirt', { data: { barcode } })).json();
  expect(scan.color).toBe('green');

  await request.post('/api/auth/logout', { data: { portal: 'volunteer' } });
  const replay = await replayCtx(`runpass_volunteer=${token}`);
  expect((await replay.post('/api/scan/tshirt', { data: { barcode } })).status()).toBe(401);
  await replay.dispose();
});

test('runner: logout revokes the runner token everywhere (replay gets 401)', async ({ request }) => {
  const { username, password } = await registerRunner(request);
  const loginRes = await request.post('/api/runner/login', { data: { username, password } });
  expect(loginRes.ok()).toBeTruthy();
  const token = tokenFrom(loginRes.headers()['set-cookie'], 'runpass_runner');
  expect(token.length).toBeGreaterThan(20);
  expect((await request.get('/api/runner/me')).status()).toBe(200);

  const out = await request.post('/api/runner/logout');
  expect(out.ok()).toBeTruthy();
  const cleared = String(out.headers()['set-cookie'] ?? '');
  expect(cleared).toContain('runpass_runner=;');
  expect(cleared.toLowerCase()).toContain('expires=thu, 01 jan 1970');
  expect((await request.get('/api/runner/me')).status()).toBe(401);

  const replay = await replayCtx(`runpass_runner=${token}`);
  expect((await replay.get('/api/runner/me')).status()).toBe(401); // old token is dead, cookie or not
  await replay.dispose();

  expect((await request.post('/api/runner/login', { data: { username, password } })).ok()).toBeTruthy();
  expect((await request.get('/api/runner/me')).status()).toBe(200);
});
