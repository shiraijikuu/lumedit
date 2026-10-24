import assert from 'node:assert/strict';
import { createSourceRouter, type OpenOrigin } from '../../src/core/raw/sourceRouting';

const origins: OpenOrigin[] = ['picker', 'drop', 'recent', 'session', 'project', 'batch'];
const rawNames = ['DSC0001.ARW', 'shot.dng', 'photo.NEF', 'x.cr3', 'y.raf', 'z.orf'];
const directNames = ['photo.jpg', 'scan.PNG', 'flat.tif', 'flat.tiff', 'anim.gif'];

const draftCalls: string[] = [];
const directCalls: string[] = [];
let draftResult = true;
let directResult = true;

const router = createSourceRouter({
  openDraft: async (origin, path, name) => { draftCalls.push(`${origin}|${name}|${path}`); return draftResult; },
  openDirect: async (origin, path, name) => { directCalls.push(`${origin}|${name}|${path}`); return directResult; },
});

// --- every origin routes RAW into the development window ---
for (const origin of origins) {
  for (const name of rawNames) {
    draftCalls.length = 0;
    directCalls.length = 0;
    const opened = await router.open(`C:/photos/${name}`, name, origin);
    assert.equal(opened, true);
    assert.deepEqual(draftCalls, [`${origin}|${name}|C:/photos/${name}`],
      `${origin} must open the RAW development window for ${name}`);
    assert.deepEqual(directCalls, [], `${origin} must not load ${name} directly`);
  }
}
console.log('  ✓ picker, drop, recent, session, project and batch all route RAW to the draft window');

// --- every origin bypasses the window for non-RAW formats ---
for (const origin of origins) {
  for (const name of directNames) {
    draftCalls.length = 0;
    directCalls.length = 0;
    await router.open(`C:/photos/${name}`, name, origin);
    assert.deepEqual(directCalls, [`${origin}|${name}|C:/photos/${name}`],
      `${origin} must load ${name} directly`);
    assert.deepEqual(draftCalls, [], `${origin} must not open the RAW window for ${name}`);
  }
}
console.log('  ✓ JPEG, PNG, TIFF and GIF bypass the RAW window from every origin');

// --- detection is case-insensitive and accepts either field carrying the extension ---
draftCalls.length = 0;
await router.open('C:/photos/IMG.ARW', 'no-extension-here', 'picker');
assert.deepEqual(draftCalls, ['picker|no-extension-here|C:/photos/IMG.ARW'],
  'a RAW path with an extensionless name is still routed to the draft window');
draftCalls.length = 0;
await router.open('C:/photos/blob', 'IMG.ARW', 'drop');
assert.deepEqual(draftCalls, ['drop|IMG.ARW|C:/photos/blob'],
  'a RAW name with an extensionless path is still routed to the draft window');
console.log('  ✓ detection is case-insensitive and checks both name and path');

// --- a cancelled draft reports false so callers can keep the previous image ---
draftResult = false;
assert.equal(await router.open('C:/photos/a.arw', 'a.arw', 'picker'), false,
  'cancelling the draft window must surface as a failed open');
draftResult = true;
directResult = false;
assert.equal(await router.open('C:/photos/a.jpg', 'a.jpg', 'picker'), false,
  'a failed direct load must surface as a failed open');
directResult = true;
console.log('  ✓ open() reports cancellation and load failures to the caller');

console.log('RAW_ENTRY_ROUTING_PASS unified RAW routing across all six entry origins');
