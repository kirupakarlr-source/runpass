import { test, expect } from '@playwright/test';
import { formFields } from './form.ts';

/** Simultaneous portal sign-ins in ONE browser (one cookie jar): admin + vendor + volunteer
 *  must coexist. Previously they shared a single cookie, so each login logged the others out. */
test('admin, vendor and volunteer stay signed in together in one browser; portal logout is scoped', async ({ request }) => {
  const id = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const phone = `9${id.slice(-9)}`;
  const reg = await request.post('/api/register', { data: { name: `Multi Login ${id}`, phone, tshirtSize: 'M', ...formFields(phone) } });
  expect(reg.ok()).toBeTruthy();
  const { barcode } = await reg.json();

  // sign in to all three portals, in sequence, in the SAME jar
  expect((await request.post('/api/auth/login', { data: { username: 'admin', password: 'admin123', portal: 'admin' } })).ok()).toBeTruthy();
  expect((await request.get('/api/admin/participants')).ok()).toBeTruthy();

  expect((await request.post('/api/auth/login', { data: { username: 'vendor1', password: 'vendor123', portal: 'vendor' } })).ok()).toBeTruthy();
  expect((await request.get('/api/vendor/orders')).ok()).toBeTruthy();
  expect((await request.get('/api/admin/participants')).ok()).toBeTruthy(); // admin still in

  expect((await request.post('/api/auth/login', { data: { username: 'volunteer1', password: 'volunteer123', portal: 'volunteer' } })).ok()).toBeTruthy();
  const scan = await (await request.post('/api/scan/tshirt', { data: { barcode } })).json();
  expect(scan.color).toBe('green');
  expect((await request.get('/api/admin/participants')).ok()).toBeTruthy(); // admin still in
  expect((await request.get('/api/vendor/orders')).ok()).toBeTruthy(); // vendor still in

  // portal-scoped /me
  const meAdmin = await (await request.get('/api/auth/me?portal=admin')).json();
  const meVendor = await (await request.get('/api/auth/me?portal=vendor')).json();
  const meVolunteer = await (await request.get('/api/auth/me?portal=volunteer')).json();
  expect(meAdmin?.role).toBe('admin');
  expect(meVendor?.role).toBe('vendor');
  expect(meVolunteer?.role).toBe('volunteer');

  // logging out of vendor leaves admin + volunteer untouched
  await request.post('/api/auth/logout', { data: { portal: 'vendor' } });
  expect((await request.get('/api/vendor/orders')).status()).toBe(403);
  expect(await (await request.get('/api/auth/me?portal=vendor')).json()).toBeNull();
  expect((await request.get('/api/admin/participants')).ok()).toBeTruthy();
  const scan2 = await (await request.post('/api/scan/tshirt', { data: { barcode } })).json();
  expect(scan2.color).toBe('amber'); // volunteer still in, scan recorded earlier
});

test('wrong-portal access still gets a precise 403 (not 401) when only that portal is signed in', async ({ request }) => {
  expect((await request.post('/api/auth/login', { data: { username: 'volunteer1', password: 'volunteer123', portal: 'volunteer' } })).ok()).toBeTruthy();
  const res = await request.get('/api/admin/participants');
  expect(res.status()).toBe(403);
  expect((await res.json()).error).toContain('Forbidden for volunteer accounts');
});
