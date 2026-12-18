import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const installerName = 'LumEdit-0.6.0-setup.exe';

function writeValidRelease(root) {
  const releaseDir = path.join(root, 'release', 'basic');
  mkdirSync(releaseDir, { recursive: true });
  const installer = Buffer.from('LumEdit CI smoke installer fixture');
  const sha512 = createHash('sha512').update(installer).digest('base64');

  writeFileSync(path.join(releaseDir, installerName), installer);
  writeFileSync(path.join(releaseDir, `${installerName}.blockmap`), 'blockmap fixture');
  writeFileSync(
    path.join(releaseDir, 'latest.yml'),
    [
      'version: 0.6.0',
      'files:',
      `  - url: ${installerName}`,
      `    sha512: ${sha512}`,
      `    size: ${installer.length}`,
      `path: ${installerName}`,
      `sha512: ${sha512}`,
      '',
    ].join('\n'),
  );
}

const validReleaseRoot = mkdtempSync(path.join(os.tmpdir(), 'lumedit-publish-valid-'));
try {
  writeValidRelease(validReleaseRoot);
  const basic = spawnSync(process.execPath, ['scripts/publish.mjs', '--dry-run', '--tier=basic'], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: { ...process.env, LUMEDIT_RELEASE_ROOT: validReleaseRoot },
  });
  assert.equal(basic.status, 0, `basic publish dry-run failed: ${basic.stderr || basic.stdout}`);
  assert.match(basic.stdout, /release[\\/]basic[\\/]LumEdit-/);
} finally {
  rmSync(validReleaseRoot, { recursive: true, force: true });
}

const ai = spawnSync(process.execPath, ['scripts/publish.mjs', '--dry-run', '--tier=ai'], {
  cwd: process.cwd(),
  encoding: 'utf8',
});
assert.notEqual(ai.status, 0, 'AI tier is local-only and must not have a publish path');
assert.match(ai.stderr, /AI.*(?:自用|不上傳|不上传)/);

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'lumedit-publish-'));
try {
  const releaseDir = path.join(tempRoot, 'release', 'basic');
  mkdirSync(releaseDir, { recursive: true });
  writeFileSync(path.join(releaseDir, 'latest.yml'), 'version: 0.6.0\n');
  const incomplete = spawnSync(process.execPath, ['scripts/publish.mjs', '--dry-run', '--tier=basic'], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: { ...process.env, LUMEDIT_RELEASE_ROOT: tempRoot },
  });
  assert.notEqual(incomplete.status, 0, 'publish must reject a release missing the installer and blockmap');
  assert.match(incomplete.stderr, /缺少.*LumEdit-0\.6\.0-setup\.exe/);
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}

const invalidManifestRoot = mkdtempSync(path.join(os.tmpdir(), 'lumedit-publish-integrity-'));
try {
  const releaseDir = path.join(invalidManifestRoot, 'release', 'basic');
  mkdirSync(releaseDir, { recursive: true });
  writeFileSync(path.join(releaseDir, installerName), 'abc');
  writeFileSync(path.join(releaseDir, `${installerName}.blockmap`), 'blockmap');
  writeFileSync(
    path.join(releaseDir, 'latest.yml'),
    [
      'version: 0.6.0',
      'files:',
      `  - url: ${installerName}`,
      '    sha512: deliberately-wrong',
      '    size: 3',
      `path: ${installerName}`,
      'sha512: deliberately-wrong',
      '',
    ].join('\n'),
  );
  const invalidManifest = spawnSync(process.execPath, ['scripts/publish.mjs', '--dry-run', '--tier=basic'], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: { ...process.env, LUMEDIT_RELEASE_ROOT: invalidManifestRoot },
  });
  assert.notEqual(invalidManifest.status, 0, 'publish must reject latest.yml whose SHA-512 does not match the installer');
  assert.match(invalidManifest.stderr, /SHA-512/);
} finally {
  rmSync(invalidManifestRoot, { recursive: true, force: true });
}

console.log('  ✓ Basic publish validates required assets and latest.yml integrity; AI publish is blocked');
