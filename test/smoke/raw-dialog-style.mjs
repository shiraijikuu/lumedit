import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../src/components/RawDevelopDialog.vue', import.meta.url), 'utf8');
const style = source.match(/<style scoped>([\s\S]*?)<\/style>/)?.[1] ?? '';
const dialogRule = style.match(/\.raw-develop-dialog\s*\{([^}]*)\}/)?.[1] ?? '';

assert.match(dialogRule, /background:\s*var\(--bg-1\)/,
  'RAW development dialog must use the defined opaque panel background');
assert.doesNotMatch(style, /var\(--panel-[12]\)|var\(--border\)/,
  'RAW development dialog must not rely on undefined theme variables that make it transparent');

console.log('RAW_DIALOG_STYLE_PASS opaque dialog and defined theme tokens');
