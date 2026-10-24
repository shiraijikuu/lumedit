// rawDecoder.ts：主进程侧编排。真正的 demosaic / PPM 解析 / 色调映射都在独立 utilityProcess
// （rawWorker.cjs）内完成 —— 不阻塞 Electron 主进程与渲染层 UI，88MB 级缓冲不占主进程内存，
// 进程结束后由 OS 一次性回收。
import path from 'node:path';
import fs from 'node:fs';
import { app, utilityProcess } from 'electron';
import type { RawFrameRequest } from '../src/core/image/rawFrame';
// Opt-in orchestration is separate so legacy decodeRawFull stays unchanged.
export { decodeRawHighBitDepth } from './rawHighBitDepth';

export type RawQuality = 'fast' | 'high';

export interface DecodedRawPng {
  png: Buffer; // 已编码 PNG（8bit sRGB）
  width: number;
  height: number;
}

function librawDir(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'libraw')
    : path.join(process.cwd(), 'build', 'libraw');
}

/** 解码看门狗上限：正常 24MP RAW 全流程约 10s；AHD 高质量模式留足余量 */
const RAW_DECODE_TIMEOUT_MS = 120_000;

interface RawWorkerMsg {
  type?: string;
  requestId?: string;
  ok?: boolean;
  png?: ArrayBuffer;
  width?: number;
  height?: number;
  phase?: string;
  ratio?: number;
  error?: string;
}

/**
 * 全分辨率 RAW 解码（手动触发）：fork 独立 rawWorker 进程 → 等待结果 → kill 释放。
 * quality：'fast'（PPG 插值，默认，快）/ 'high'（AHD + 小波降噪，慢、最高质量）。
 * frame：目标机身标准画幅（渲染层由预览解码得到）；传入后解码结果会裁到该画幅，与相机/PS 一致。
 * onProgress：阶段名 + 0~1。
 *
 * ⚠ 必须有看门狗：worker 是独立进程，一旦它既不回消息也不退出（原生崩溃后僵死、
 * 管道写满阻塞、dcraw_emu 卡在等输入），这里会永远悬着 —— 界面表现就是
 * 「点了载入全分辨率，一直停在载入中，没有任何成功或失败提示」。
 * 超时后主动 kill 并 reject，让上层能给出明确失败原因。
 */
export function decodeRawFull(
  rawPath: string,
  quality: RawQuality = 'fast',
  frame?: RawFrameRequest | null,
  onProgress?: (phase: string, ratio: number) => void
): Promise<DecodedRawPng> {
  return new Promise<DecodedRawPng>((resolve, reject) => {
    if (!fs.existsSync(rawPath)) {
      reject(new Error('RAW 文件不存在'));
      return;
    }

    const worker = utilityProcess.fork(path.join(__dirname, 'rawWorker.cjs'), [], {
      stdio: ['ignore', 'pipe', 'pipe'],
      serviceName: 'lumedit-raw',
    });
    const requestId =
      'raw-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
    let settled = false;

    const cleanup = (): void => {
      clearTimeout(watchdog);
      worker.kill();
    };

    // 看门狗：宁可报超时，也不要让用户对着一个永远不动的进度条
    const watchdog = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('RAW 解码超时（超过 120 秒无响应），已终止解码进程，可重试'));
    }, RAW_DECODE_TIMEOUT_MS);

    worker.on('message', (m: RawWorkerMsg) => {
      if (m.type === 'ready') {
        worker.postMessage({
          type: 'decode',
          requestId,
          rawPath,
          librawDir: librawDir(),
          quality,
          frame: frame ?? null,
        });
        return;
      }
      if (m.type === 'progress' && m.phase) {
        onProgress?.(m.phase, m.ratio ?? 0);
        return;
      }
      if (m.type === 'result') {
        if (settled || m.requestId !== requestId) return;
        settled = true;
        if (m.ok && m.png && m.width && m.height) {
          const png = Buffer.from(m.png);
          cleanup();
          resolve({ png, width: m.width, height: m.height });
        } else {
          cleanup();
          reject(new Error(m.error || 'LibRaw 解码失败'));
        }
        return;
      }
      if (m.type === 'fatal') {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(m.error || 'RAW 进程异常'));
      }
    });

    worker.stderr?.on('data', (d: Buffer) => {
      const line = d.toString().trim();
      if (line) console.error('[raw stderr]', line);
    });

    // 原生崩溃 / 进程提前退出兜底
    worker.on('exit', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(code === 0 ? 'RAW 进程提前结束' : `RAW 进程异常退出 (${code})，可重试`));
    });
  });
}
