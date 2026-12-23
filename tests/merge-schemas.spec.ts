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
