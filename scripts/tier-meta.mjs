import path from 'node:path';

export const TIER_META = Object.freeze({
  ai: Object.freeze({ version: '0.6.5', build: 30, config: 'electron-builder.yml' }),
  basic: Object.freeze({ version: '0.6.0', build: 29, config: 'electron-builder.basic.yml' }),
});

export function resolveTier(argv = process.argv, env = process.env, fallback = 'basic') {
  const arg = argv.find((a) => a.startsWith('--tier='))?.split('=')[1];
  const value = arg || env.LUMEDIT_TIER || fallback;
  if (value !== 'ai' && value !== 'basic') throw new Error(`未知档位：${value}`);
  return value;
}

export function requiredReleaseAssetPaths(root, tier) {
  const { version } = TIER_META[tier];
  const dir = path.join(root, 'release', tier);
  return [
    path.join(dir, `LumEdit-${version}-setup.exe`),
    path.join(dir, `LumEdit-${version}-setup.exe.blockmap`),
    path.join(dir, 'latest.yml'),
  ];
}

export function releaseAssetPaths(root, tier) {
  const { version } = TIER_META[tier];
  const dir = path.join(root, 'release', tier);
  return [...requiredReleaseAssetPaths(root, tier), path.join(dir, `LumEdit-${version}-portable.exe`)];
}
