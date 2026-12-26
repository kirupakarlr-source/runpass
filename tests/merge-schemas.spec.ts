import { test, expect } from '@playwright/test';
import { mergeSchemas } from '../server/postgresDb.ts';

/** Unit tests for the hosted document three-way merge: a stale instance's incidental write
 *  (lease expiry, login timestamp) must never clobber newer settings saved elsewhere —
 *  the "certificate landscape reverts to portrait" bug. */

type AnySchema = Record<string, unknown>;
const doc = (over: AnySchema = {}): AnySchema =>
  ({ participants: [], users: [], duplicates: [], advertisements: [], ...over }) as AnySchema;

const printWith = (w: number, h: number): AnySchema =>
  ({ settings: { exitLayout: { paperWidthMm: w, paperHeightMm: h, paperPreset: 'a5' }, layout: { paperWidthMm: 58, paperHeightMm: 40 } } });

test('stale writer does not clobber newer print settings (landscape survives)', () => {
  const base = doc({ print: printWith(148, 210) }); // portrait, as last loaded by both
  const ours = doc({ print: printWith(148, 210) }); // stale writer: print unchanged from base
  const theirs = doc({ print: printWith(210, 148) }); // another instance switched to landscape
  const merged = mergeSchemas(ours as never, theirs as never, base as never) as unknown as AnySchema;
  const exit = ((merged.print as AnySchema).settings as AnySchema).exitLayout as AnySchema;
  expect(exit.paperWidthMm).toBe(210);
  expect(exit.paperHeightMm).toBe(148);
});

test('writer’s own settings change still wins when theirs is unchanged', () => {
  const base = doc({ print: printWith(148, 210) });
  const ours = doc({ print: printWith(210, 148) }); // we switched to landscape
  const theirs = doc({ print: printWith(148, 210) });
  const merged = mergeSchemas(ours as never, theirs as never, base as never) as unknown as AnySchema;
  const exit = ((merged.print as AnySchema).settings as AnySchema).exitLayout as AnySchema;
  expect(exit.paperWidthMm).toBe(210);
  expect(exit.paperHeightMm).toBe(148);
});

test('disjoint sub-changes from both writers are both preserved', () => {
  const base = doc({
    print: printWith(148, 210),
    settings: { labels: { tshirts: 'T-Shirts', certificates: 'Certificates' } },
  });
  const ours = doc({
    print: printWith(148, 210),
    settings: { labels: { tshirts: 'Tees', certificates: 'Certificates' } }, // we renamed one label
  });
  const theirs = doc({
    print: printWith(210, 148), // they switched the paper to landscape
    settings: { labels: { tshirts: 'T-Shirts', certificates: 'Certificates' } },
  });
  const merged = mergeSchemas(ours as never, theirs as never, base as never) as unknown as AnySchema;
  const exit = ((merged.print as AnySchema).settings as AnySchema).exitLayout as AnySchema;
  expect(exit.paperWidthMm).toBe(210);
  const labels = (merged.settings as AnySchema).labels as AnySchema;
  expect(labels.tshirts).toBe('Tees');
});

test('both writers changed the same scalar: the writer (ours) wins', () => {
  const base = doc({ print: printWith(148, 210) });
  const ours = doc({ print: printWith(300, 200) });
  const theirs = doc({ print: printWith(210, 148) });
  const merged = mergeSchemas(ours as never, theirs as never, base as never) as unknown as AnySchema;
  const exit = ((merged.print as AnySchema).settings as AnySchema).exitLayout as AnySchema;
  expect(exit.paperWidthMm).toBe(300);
});

// ---------- lists: two server instances saving at the same moment (hosted site, several desks) ----------
const runner = (id: string, over: AnySchema = {}): AnySchema => ({ id, barcode: `RUN-${id}`, name: `Runner ${id}`, ...over });
const merge = (ours: AnySchema, theirs: AnySchema, base: AnySchema) =>
  mergeSchemas(structuredClone(ours) as never, structuredClone(theirs) as never, structuredClone(base) as never);
const find = <T extends { id?: string }>(list: T[] | undefined, id: string) => list!.find((x) => x.id === id)!;

test('two desks check in two runners at the same moment: both check-ins are kept', () => {
  const base = doc({ participants: [runner('a'), runner('b')] });
  const theirs = doc({ participants: [runner('a', { tshirtIssuedAt: '2026-01-10T00:30:00Z', tshirtIssuedBy: 'desk1' }), runner('b')] });
  const ours = doc({ participants: [runner('a'), runner('b', { tshirtIssuedAt: '2026-01-10T00:30:01Z', tshirtIssuedBy: 'desk2' })] });
  const m = merge(ours, theirs, base);
  expect(find(m.participants, 'a').tshirtIssuedBy).toBe('desk1');
  expect(find(m.participants, 'b').tshirtIssuedBy).toBe('desk2'); // was lost: the volunteer saw green, the runner stayed "not checked in"
});

test('the same runner scanned at two desks: the scan saved first counts; a change to another field is kept too', () => {
  const base = doc({ participants: [runner('a', { blockedAt: 'x' })] });
  const theirs = doc({ participants: [runner('a', { blockedAt: 'x', tshirtIssuedAt: '2026-01-10T00:30:00Z', tshirtIssuedBy: 'desk1', printNumber: 1001 })] });
  const ours = doc({ participants: [runner('a', { tshirtIssuedAt: '2026-01-10T00:30:02Z', tshirtIssuedBy: 'desk2', printNumber: 1002 })] }); // and unblocked by an admin
  const a = find(merge(ours, theirs, base).participants, 'a');
  expect(a).toMatchObject({ tshirtIssuedAt: '2026-01-10T00:30:00Z', tshirtIssuedBy: 'desk1', printNumber: 1001 });
  expect(a.blockedAt).toBeUndefined(); // a removed field stays removed
});

test('the same runner scanned at two desks: the later scan leaves no second history line, label or message', () => {
  const scan = (id: string, at: string, by: string) => ({ id, type: 'ENTRY', participantId: 'a', barcode: 'RUN-a', at, by });
  const label = (id: string, transactionId: string, number: string, status = 'PENDING') => ({ id, transactionId, participantId: 'a', status, data: { name: 'a', number } });
  const side = (n: string, at: string, by: string, bib: number) => doc({
    participants: [runner('a', { tshirtIssuedAt: at, tshirtIssuedBy: by, printNumber: bib, notifications: [{ id: 'r', kind: 'registered', at: '0' }, { id: `n${n}`, kind: 'checkin', at }] })],
    transactions: [scan(`t${n}`, at, by)], printJobs: [label(`j${n}`, `t${n}`, String(bib))],
  });
  const base = doc({ participants: [runner('a', { notifications: [{ id: 'r', kind: 'registered', at: '0' }] })], transactions: [], printJobs: [] });
  const m = merge(side('2', '2', 'desk2', 1002), side('1', '1', 'desk1', 1001), base);
  expect(m.transactions!.map((x) => x.id)).toEqual(['t1']);
  expect(m.printJobs!.map((j) => [j.id, j.data.number])).toEqual([['j1', '1001']]); // the other label had the wrong bib number
  expect(m.participants[0].notifications!.map((n) => n.id)).toEqual(['r', 'n1']);
  // two different runners: nothing is dropped
  const other = doc({ participants: [runner('a'), runner('b', { tshirtIssuedAt: '2', tshirtIssuedBy: 'desk2' })], transactions: [{ ...scan('t3', '2', 'desk2'), participantId: 'b' }] });
  const both = doc({ participants: [runner('a', { tshirtIssuedAt: '1', tshirtIssuedBy: 'desk1' }), runner('b')], transactions: [scan('t1', '1', 'desk1')] });
  expect(merge(other, both, doc({ participants: [runner('a'), runner('b')] })).transactions!.map((x) => x.id).sort()).toEqual(['t1', 't3']);
});

test('two sign-ups on two servers: the same phone number is one runner, two runners never share a username', () => {
  const base = doc({ participants: [runner('old', { phone: '9000000000', username: 'nir_swadeshi' })] });
  const theirs = structuredClone(base);
  (theirs.participants as AnySchema[]).push(runner('a', { phone: '9876543210', username: 'nir_swadeshi2' }));
  const ours = structuredClone(base);
  (ours.participants as AnySchema[]).push(
    runner('b', { phone: '9876543210', username: 'nir_swadeshi2', submittedAt: '2026-01-10T00:30:00Z' }), // the same person again: no answer had come
    runner('c', { phone: '9876543211', username: 'nir_swadeshi3' }), runner('d', { phone: '9876543212', username: 'nir_swadeshi2' }),
  );
  const m = merge(ours, theirs, base);
  expect(m.participants.map((p) => [p.id, p.username]).sort()).toEqual([['a', 'nir_swadeshi2'], ['c', 'nir_swadeshi3'], ['d', 'nir_swadeshi4'], ['old', 'nir_swadeshi']]);
  expect(m.duplicates).toMatchObject([{ phone: '9876543210', attemptedAt: '2026-01-10T00:30:00Z' }]);
  // saved again after another clash: nothing changes any more
  const next = merge(m as never, theirs, theirs);
  expect(next.participants.map((p) => p.username).sort()).toEqual(m.participants.map((p) => p.username).sort());
  expect(next.duplicates).toHaveLength(1);
});

test('one item ordered twice by a double tap that reached two servers is one order; other orders stay', () => {
  const order = (id: string, product: number, participantId = 'a') => ({ id, participantId, cardId: 'c', product });
  const base = doc({ orders: [order('1', 0)] });
  const m = merge(doc({ orders: [order('1', 0), order('3', 1), order('4', 2)] }), doc({ orders: [order('1', 0), order('2', 1), order('5', 1, 'b')] }), base);
  expect(m.orders!.map((o) => o.id).sort()).toEqual(['1', '2', '4', '5']);
});

test('two desks give out the same next bib number: the second runner moves to the next free one, message and waiting label too', () => {
  const note = (bib: number) => [{ id: `n${bib}`, kind: 'checkin', at: '2026-01-10T00:30:01Z', text: `Your bib is ${bib}`, tpl: { bib } }];
  const base = doc({ participants: [runner('a'), runner('b'), runner('c', { printNumber: 1000 })], print: { nextNumber: 1001 } });
  const theirs = doc({ participants: [runner('a', { printNumber: 1001, tshirtIssuedAt: '1' }), runner('b'), runner('c', { printNumber: 1000 })], print: { nextNumber: 1002 } });
  const ours = doc({
    participants: [runner('a'), runner('b', { printNumber: 1001, tshirtIssuedAt: '2', notifications: note(1001) }), runner('c', { printNumber: 1000 })], print: { nextNumber: 1002 },
    printJobs: [{ id: 'j', participantId: 'b', status: 'PENDING', data: { name: 'b', number: '1001', barcode: '1001' } }],
  });
  const m = merge(ours, theirs, base);
  expect(m.participants.map((p) => p.printNumber).sort()).toEqual([1000, 1001, 1002]);
  expect(find(m.participants, 'a').printNumber).toBe(1001);
  const b = find(m.participants, 'b');
  expect(b.printNumber).toBe(1002);
  expect(b.notifications![0]).toMatchObject({ text: 'Your bib is 1002', tpl: { bib: 1002 } });
  expect(find(m.printJobs, 'j').data).toMatchObject({ number: '1002', barcode: '1002' });
  expect(m.print!.nextNumber).toBe(1003);
});

test('accounts, ads, orders and print jobs: our change survives a save by another instance; a sign-out is never undone', () => {
  const base = doc({
    users: [{ id: 'v', username: 'v', role: 'volunteer', disabled: false, sessionVersion: 1 }], advertisements: [{ id: 'ad', active: true }],
    orders: [{ id: 'o', product: 0 }], printJobs: [{ id: 'j', status: 'PRINTING', data: {} }],
  });
  const theirs = structuredClone(base); (theirs.users as AnySchema[])[0].sessionVersion = 3;
  const ours = structuredClone(base);
  Object.assign((ours.users as AnySchema[])[0], { disabled: true, sessionVersion: 2 });
  (ours.advertisements as AnySchema[])[0].active = false;
  (ours.orders as AnySchema[])[0].doneAt = 'now';
  (ours.printJobs as AnySchema[])[0].status = 'PRINTED';
  const m = merge(ours, theirs, base);
  expect(m.users[0]).toMatchObject({ disabled: true, sessionVersion: 3 });
  expect(m.advertisements[0].active).toBe(false);
  expect(m.orders![0].doneAt).toBe('now');
  expect(m.printJobs![0].status).toBe('PRINTED');
});

test('messages from both sides are kept in time order; entries without an id are not doubled', () => {
  const n = (id: string, at: string) => ({ id, kind: 'checkin', at });
  const base = doc({ participants: [runner('a', { notifications: [n('1', '1')] })], duplicates: [{ phone: '9', attemptedAt: 'x' }] });
  const theirs = structuredClone(base); (theirs.participants as AnySchema[])[0].notifications = [n('1', '1'), n('3', '3')];
  const ours = structuredClone(base); (ours.participants as AnySchema[])[0].notifications = [n('1', '1'), n('2', '2')];
  const m = merge(ours, theirs, base);
  expect(m.participants[0].notifications!.map((x) => x.id)).toEqual(['1', '2', '3']);
  expect(m.duplicates).toHaveLength(1);
});

test('print jobs an admin removed stay removed – unless the printer has touched them since', () => {
  const job = (id: string, status = 'PENDING') => ({ id, status, data: { name: 'x', number: id } });
  const saved = (id: string, status = 'PENDING') => ({ id, data: { number: id, name: 'x' }, status }); // Postgres changes the order of the fields: that is no change
  const base = doc({ printJobs: [job('1'), job('2'), job('3')] });
  const ours = doc({ printJobs: [job('3')] }); // 1 and 2 removed here
  const theirs = doc({ printJobs: [saved('1'), saved('2', 'PRINTING'), saved('3'), saved('4')] });
  expect(merge(ours, theirs, base).printJobs!.map((j) => j.id).sort()).toEqual(['2', '3', '4']);
});

test('extra scan points: both desks’ stamps are kept; for the same point the first saved counts', () => {
  const base = doc({ participants: [runner('a')] });
  const theirs = doc({ participants: [runner('a', { stamps: { water: { at: '1', by: 'x' } } })] });
  const ours = doc({ participants: [runner('a', { stamps: { water: { at: '2', by: 'y' }, medal: { at: '2', by: 'y' } } })] });
  expect(merge(ours, theirs, base).participants[0].stamps).toEqual({ water: { at: '1', by: 'x' }, medal: { at: '2', by: 'y' } });
});

test('two admins save different certificates at the same moment: one of them counts, never a mixture', () => {
  const cert = (w: number, id: string) => ({ v: 1, w, h: 300 - w, paper: '#ffffff', palette: ['#112233'], parts: [{ id, type: 'line', x: 1, y: 1, w: 9, thick: 1, colour: 'p0' }] });
  const withCert = (certificate: unknown) => doc({ print: { settings: {}, template: { enabled: true, certificate } } });
  const merged = mergeSchemas(withCert(cert(90, 'ours')) as never, withCert(cert(210, 'theirs')) as never, withCert(cert(210, 'base')) as never) as unknown as { print: { template: { certificate: unknown } } };
  expect(merged.print.template.certificate).toEqual(cert(90, 'ours'));
});
