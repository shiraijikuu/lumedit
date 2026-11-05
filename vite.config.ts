import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import electron from 'vite-plugin-electron/simple';
import renderer from 'vite-plugin-electron-renderer';
import { resolve } from 'node:path';
import fs from 'node:fs';
import { build as esbuildBuild } from 'esbuild';
import { TIER_META } from './scripts/tier-meta.mjs';

// 双档构建：LUMEDIT_TIER=basic 产出基础版（0.6.0），默认/ai 产出 AI 自用版（0.6.5）。
// 版本与 build 号的唯一来源是 scripts/tier-meta.mjs，这里直接读，避免两处各写一份后漂移。
// electron-builder 的产物版本由 scripts/dist.mjs 用 -c.version 覆盖。
const APP_TIER = process.env.LUMEDIT_TIER === 'basic' ? 'basic' : 'ai';
const APP_META = TIER_META[APP_TIER];
const appDefines: Record<string, string> = {
  __APP_TIER__: JSON.stringify(APP_TIER),
  __APP_VERSION__: JSON.stringify(APP_META.version),
  __APP_BUILD__: String(APP_META.build),
};

// 构建后把 ONNX Runtime Web 的 UMD 与 wasm 运行时拷到 dist/ort（AI Worker 经 lumedit://ort 加载）。
// dev 不拷贝（主进程协议直接指向 node_modules）。
function copyOrtRuntime() {
  return {
    name: 'copy-ort-runtime',
    apply: 'build' as const,
    closeBundle() {
      const srcDir = resolve(__dirname, 'node_modules/onnxruntime-web/dist');
      const outDir = resolve(__dirname, 'dist/ort');
      fs.mkdirSync(outDir, { recursive: true });
      // ort.webgpu.min.js 同时内置 WebGPU EP 与 WASM 回退（回退复用 jsep wasm）；
      // 保留 ort.min.js（仅 WASM）供兼容/诊断
      const want = (n: string) =>
        n === 'ort.min.js' || n === 'ort.webgpu.min.js' || /^ort-wasm.+\.(wasm|mjs)$/.test(n);
      const files = fs.readdirSync(srcDir).filter(want);
      for (const f of files) fs.copyFileSync(resolve(srcDir, f), resolve(outDir, f));
      console.log('[ort] runtime copied:', files.join(', '));
    },
  };
}

// 把原生 AI 推理进程（Electron utilityProcess 独立子进程）用 esbuild 打成 dist-electron/aiWorker.cjs。
// 必须独立于 vite-plugin-electron 的 main 入口：AI 在独立 OS 进程 require onnxruntime-node/sharp，
// 原生崩溃被进程边界隔离、不闪退主程序；这两个原生依赖标记 external，运行时从解包的 node_modules 加载。dev 与 build 都会产出。
function buildAiWorkerPlugin() {
  const buildWorker = () =>
    esbuildBuild({
      entryPoints: ['electron/aiNative/aiWorker.ts'],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node20',
      external: ['sharp', 'onnxruntime-node'],
      outfile: 'dist-electron/aiWorker.cjs',
      logLevel: 'silent',
    }).catch((e) => console.error('[aiWorker] build failed:', e));
  return {
    name: 'build-ai-worker',
    apply: 'build' as const,
    closeBundle() {
      return buildWorker();
    },
  };
}
// dev 模式专用：服务器启动前先构建一次，并在 aiNative 源码变动时重建
function buildAiWorkerDevPlugin() {
  const buildWorker = () =>
    esbuildBuild({
      entryPoints: ['electron/aiNative/aiWorker.ts'],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node20',
      external: ['sharp', 'onnxruntime-node'],
      outfile: 'dist-electron/aiWorker.cjs',
      logLevel: 'silent',
    }).catch((e) => console.error('[aiWorker] build failed:', e));
  return {
    name: 'build-ai-worker-dev',
    apply: 'serve' as const,
    async buildStart() {
      await buildWorker();
    },
    configureServer(server: { watcher: { add: (p: string) => void; on: (e: string, cb: (p: string) => void) => void } }) {
      server.watcher.add('electron/aiNative/**');
      server.watcher.on('change', (p) => {
        if (p.replace(/\\/g, '/').includes('electron/aiNative/')) void buildWorker();
      });
    },
  };
}

// 把 RAW 全分辨率 demosaic 进程用 esbuild 打成 dist-electron/rawWorker.cjs。
// 零原生依赖：PNG 编码改用 Node 内置 zlib 手写（electron/rawNative/pngEncode.ts），
// 因此不 external sharp —— 纯净版（basic tier）不打包 sharp 也不会再报 Cannot find module。
// dev 与 build 都会产出。
function buildRawWorkerPlugin() {
  const buildWorker = () =>
    esbuildBuild({
      entryPoints: ['electron/rawNative/rawWorker.ts'],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node20',
      outfile: 'dist-electron/rawWorker.cjs',
      logLevel: 'silent',
    }).catch((e) => console.error('[rawWorker] build failed:', e));
  return {
    name: 'build-raw-worker',
    apply: 'build' as const,
    closeBundle() {
      return buildWorker();
    },
  };
}
// dev 模式专用：服务器启动前先构建一次，并在 rawNative 源码变动时重建
function buildRawWorkerDevPlugin() {
  const buildWorker = () =>
    esbuildBuild({
      entryPoints: ['electron/rawNative/rawWorker.ts'],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node20',
      outfile: 'dist-electron/rawWorker.cjs',
      logLevel: 'silent',
    }).catch((e) => console.error('[rawWorker] build failed:', e));
  return {
    name: 'build-raw-worker-dev',
    apply: 'serve' as const,
    async buildStart() {
      await buildWorker();
    },
    configureServer(server: { watcher: { add: (p: string) => void; on: (e: string, cb: (p: string) => void) => void } }) {
      server.watcher.add('electron/rawNative/**');
      server.watcher.on('change', (p) => {
        if (p.replace(/\\/g, '/').includes('electron/rawNative/')) void buildWorker();
      });
    },
  };
}

// Electron + Vite + Vue3 脚手架配置
export default defineConfig({
  define: appDefines,
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
  plugins: [
    vue(),
    electron({
      main: {
        entry: 'electron/main.ts',
        vite: {
          define: appDefines,
          build: {
            outDir: 'dist-electron',
            // 插件默认 lib.formats=['es']（package.json type:module），mergeConfig 对数组是
            // 拼接语义 → 实际为 ['es','cjs'] 双输出。fileName 按格式分流：ES 产物写到独立
            // 文件（打包时排除），main.cjs 只由 CJS 输出写入，避免同名双写互相截断损坏
            // （此前 dev 启动报 SyntaxError 即此因）。
            lib: {
              entry: 'electron/main.ts',
              formats: ['cjs'],
              fileName: (format) => (format === 'es' ? 'main.es.mjs' : 'main.cjs'),
            },
            // 原生 AI 依赖含 .node/.dll，不能 bundle 进 main.cjs，运行时从解包的 node_modules require
            rollupOptions: {
              external: ['onnxruntime-node', 'sharp', /^@img\//],
            },
          },
        },
      },
      preload: {
        input: resolve(__dirname, 'electron/preload.ts'),
        vite: {
          define: appDefines,
          build: {
            outDir: 'dist-electron',
            lib: {
              entry: resolve(__dirname, 'electron/preload.ts'),
              formats: ['cjs'],
              fileName: () => 'preload.cjs',
            },
            // 插件 preload 默认 entryFileNames 为 .mjs（type:module），必须显式压回 .cjs
            rollupOptions: { output: { format: 'cjs', entryFileNames: 'preload.cjs' } },
          },
        },
      },
    }),
    renderer(),
    buildAiWorkerDevPlugin(),
    buildAiWorkerPlugin(),
    buildRawWorkerDevPlugin(),
    buildRawWorkerPlugin(),
    copyOrtRuntime(),
  ],
  worker: {
    // file:// 生产环境下 classic worker 更稳，依赖由 rollup 内联进单文件
    format: 'iife',
  },
  // 生产为 file:// 加载，资源与动态 chunk 全部使用相对路径
  base: './',
  assetsInclude: ['**/*.cube'],
  build: {
    outDir: 'dist',
    target: 'es2020',
    sourcemap: true,
    // camera-watermark 工作室整页放在 public/cwm，由 Vite 原样拷到 dist/cwm
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
      },
    },
  },
  server: {
    port: 5173,
  },
});
