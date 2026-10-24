import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { sha512FileBase64 } from './tooling-io.mjs';

function requiredValue(text, key) {
  const match = text.match(new RegExp(`^${key}:\\s*(\\S+)\\s*$`, 'm'));
  if (!match) throw new Error(`latest.yml 缺少 ${key}`);
  return match[1];
}

function requiredAssetEntry(text) {
  const match = text.match(
    /^\s*-\s+url:\s*(\S+)\s*\r?\n\s+sha512:\s*(\S+)\s*\r?\n\s+size:\s*(\d+)\s*$/m,
  );
  if (!match) throw new Error('latest.yml 缺少安装包 files 条目');
  return { url: match[1], sha512: match[2], size: Number(match[3]) };
}

export async function assertLatestYmlMatchesInstaller(latestYmlPath, installerPath, expectedVersion) {
  const text = await readFile(latestYmlPath, 'utf8');
  const entry = requiredAssetEntry(text);
  const installerName = path.basename(installerPath);
  const actualSize = (await stat(installerPath)).size;
  const actualSha512 = await sha512FileBase64(installerPath);

  if (requiredValue(text, 'version') !== expectedVersion) throw new Error(`latest.yml 版本不符：应为 ${expectedVersion}`);
  if (entry.url !== installerName || requiredValue(text, 'path') !== installerName) {
    throw new Error(`latest.yml 安装包名不符：应为 ${installerName}`);
  }
  if (entry.size !== actualSize) throw new Error(`latest.yml size 不符：清单 ${entry.size}，实际 ${actualSize}`);
  if (entry.sha512 !== actualSha512 || requiredValue(text, 'sha512') !== actualSha512) {
    throw new Error('latest.yml SHA-512 与安装包不符');
  }
}

export function stagingAssetName(name, nonce = Date.now()) {
  return `${name}.uploading-${nonce}`;
}
