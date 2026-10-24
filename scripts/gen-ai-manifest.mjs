// 生成 build/ai-models/manifest.json（内置模型清单）：计算主文件与外部权重(.onnx.data/.data)的
// sha256/字节数，key = featureId@version-<主文件sha8>，与渲染层 registry / 主进程 ModelStore 规则一致。
// 用法： node scripts/gen-ai-manifest.mjs
import { writeFileSync, existsSync, statSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256File } from './tooling-io.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'build', 'ai-models');

/** 内置模型元数据（file / dataFiles 必须与磁盘文件名完全一致；外部权重文件名不可改，ONNX 按原名引用） */
const defs = [
  {
    key: 'masking@1.0.1',
    featureId: 'masking',
    version: '1.0.1',
    file: 'efficientsam-ti-web-basic-1024.onnx',
    license: 'Apache-2.0',
    licenseFile: 'LICENSE-EfficientSAM.txt',
    upstream: 'https://github.com/yformer/EfficientSAM',
    // 随包文件是 ORT 重保存版（48,339,177 B ≠ 官方 41,365,520 B）= 对 Apache-2.0 作品的修改；
    // §4(b) 改动声明已写入 THIRD_PARTY_NOTICES.md「内置 AI 模型」一节。
    redistribution: 'allowed',
    note: 'EfficientSAM-Ti，Web 形状适配版（补全 Tile 节点声明），智能蒙版点选分割。',
  },
  {
    key: 'portrait-matting@1.0.0',
    featureId: 'portrait-matting',
    version: '1.0.0',
    file: 'birefnet-portrait-fp16.onnx',
    license: 'MIT',
    upstream: 'https://github.com/ZhengPeng7/BiRefNet-portrait',
    // 许可链已闭合（onnx-community model card 声明 mit + base_model）；
    // MIT 全文（licenses/LICENSE-BiRefNet.txt）+ 归属 + 转换来源已写入 THIRD_PARTY_NOTICES.md。
    redistribution: 'allowed',
    note: 'BiRefNet-portrait fp16（onnx-community 转换），DirectML 原生推理，人像抠图 SOTA。',
  },
  {
    key: 'denoise@1.0.0',
    featureId: 'denoise',
    version: '1.0.0',
    file: 'scunet_color_real_psnr.onnx',
    dataFiles: ['scunet_color_real_psnr.onnx.data'],
    license: 'Apache-2.0（代码）/ MIT（KAIR v1.0 发布权重）—— 归属待单一化',
    upstream: 'https://github.com/cszn/SCUNet',
    redistribution: 'pending',
    note: 'SCUNet color_real_psnr（真实照片降噪），fp32，空间尺寸 pad 到 64 倍数，WebGPU EP。',
  },
  {
    key: 'super-res@1.0.0',
    featureId: 'super-res',
    version: '1.0.0',
    file: 'realesrgan-x4-fp16.onnx',
    license: 'BSD-3-Clause（代码）；权重许可范围权利人未明示',
    upstream: 'https://github.com/xinntao/Real-ESRGAN',
    redistribution: 'pending',
    note: 'RealESRGAN_x4plus（RRDBNet，16.7M 参数）的 fp16 导出，非 checklist 核过的 realesr-general-x4v3；[0,1] fp16 NCHW，DirectML，分块(tile)推理，x2 由 x4 缩回。',
  },
  {
    key: 'inpaint@1.0.0',
    featureId: 'inpaint',
    version: '1.0.0',
    file: 'migan-inpaint.onnx',
    license: 'MIT',
    upstream: 'https://github.com/Picsart-AI-Research/MI-GAN',
    // 许可链闭合：权利人仓库有专门覆盖权重的 LICENSE-WEIGHTS（MIT）；作者 HF 仓库
    // andraniksargsyan/migan 亦带 MIT LICENSE（licenses/LICENSE-MI-GAN-HF.txt），
    // 其 migan_pipeline_v2.onnx 与随包文件 sha256 逐字节一致（6f1f3530…）。
    redistribution: 'allowed',
    note: 'MI-GAN 生成式移除（= andraniksargsyan/migan 的 migan_pipeline_v2.onnx，sha256 逐字节一致），uint8 image(原图,不预抠)+mask(255=洞)，DirectML，涂抹 bbox 裁剪推理后贴回。',
  },
  {
    key: 'sharpen@1.0.0',
    featureId: 'sharpen',
    version: '1.0.0',
    file: 'quicksrnetsmall.onnx',
    dataFiles: ['quicksrnetsmall.data'],
    license: 'Qualcomm AI Hub Model License（非 SPDX）',
    upstream: 'https://github.com/quic/aimet-model-zoo',
    // aimet-model-zoo 的 BSD-3-Clause LICENSE.md 实读确认只谈 software/source/binary form，
    // 不覆盖 models/weights；Qualcomm AI Hub Model License 原文未取到。维持硬阻断，建议换候选模型。
    redistribution: 'blocked',
    note: 'QuickSRNetSmall，固定 128 输入 x4 输出 fp32 [0,1]，DirectML，分块细节增强/轻锐化。',
  },
  {
    key: 'depth@1.0.0',
    featureId: 'depth',
    version: '1.0.0',
    file: 'depth-anything-small-fp16.onnx',
    license: 'Apache-2.0',
    upstream: 'https://github.com/DepthAnything/Depth-Anything-V2',
    // 三环全闭合：代码 Apache-2.0；README 明文「Small = Apache-2.0，Base/Large/Giant = CC-BY-NC-4.0」；
    // 转换仓库 onnx-community/depth-anything-v2-small 的 onnx/model_fp16.onnx 与随包文件
    // sha256 逐字节一致（2df6223f…），且该仓库声明 license:apache-2.0 + base_model。
    redistribution: 'allowed',
    note: 'Depth Anything V2 Small fp16（= onnx-community/depth-anything-v2-small 的 onnx/model_fp16.onnx，sha256 逐字节一致）；518² ImageNet 归一化，输出相对深度，近景=高值。',
  },
  {
    key: 'subject@1.0.0',
    featureId: 'subject',
    version: '1.0.0',
    file: 'birefnet-lite-fp16.onnx',
    license: 'MIT',
    upstream: 'https://github.com/ZhengPeng7/BiRefNet_lite',
    // 转换仓库 onnx-community/BiRefNet_lite-ONNX 声明 license:mit + base_model，
    // 其 onnx/model_fp16.onnx 与随包文件 sha256 逐字节一致（d39b897c…）。
    redistribution: 'allowed',
    note: 'BiRefNet-lite fp16（= onnx-community/BiRefNet_lite-ONNX 的 onnx/model_fp16.onnx，sha256 逐字节一致），通用显著主体分割（不限人像），1024²，输出主体 alpha。',
  },
  {
    key: 'face-parsing@1.0.0',
    featureId: 'face-parsing',
    version: '1.0.0',
    file: 'face-parsing-fp16.onnx',
    license: 'REJECTED：non-commercial research/educational only，无可附带许可文本',
    upstream: 'https://huggingface.co/jonathandinu/face-parsing',
    // 权利人唯一授权语句为「非商用研究/教育」，修图软件的实际使用不在范围内；仓库无 LICENSE/版权行；
    // 基座 nvidia/mit-b5 为 license:other、训练集 CelebAMask-HQ 限研究用途。禁止再分发，仅限自用档。
    redistribution: 'blocked',
    note: 'Segformer face parsing fp16，512² ImageNet，19 类标签（皮肤/眼/眉/唇/头发），供 Face Refinement 分区精修。',
  },
  {
    key: 'face-detect@1.0.0',
    featureId: 'face-detect',
    version: '1.0.0',
    file: 'face-detect-yunet.onnx',
    license: 'MIT',
    licenseFile: 'ATTRIBUTION-YuNet.txt',
    upstream: 'https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet',
    // 上游 LICENSE 原文已实读为 MIT（Copyright (c) 2020 Shiqi Yu），存于 licenses/LICENSE-YuNet-upstream.txt；
    // 随包为未修改再分发，归属见 ATTRIBUTION-YuNet.txt。
    redistribution: 'allowed',
    note: 'YuNet 人脸检测（2023mar 版，232KB），未修改再分发；640² 输入、BGR、0~255 不归一化。ATTRIBUTION-YuNet.txt 为自写归属说明，非许可文本。',
  },
];

async function hashSize(name) {
  const fp = join(dir, name);
  if (!existsSync(fp)) throw new Error('缺失文件：' + fp);
  return { sha256: await sha256File(fp), size: statSync(fp).size };
}

const models = [];
for (const d of defs) {
  const main = await hashSize(d.file);
  const dataFiles = [];
  for (const df of d.dataFiles ?? []) {
    const h = await hashSize(df);
    dataFiles.push({ file: df, sha256: h.sha256, size: h.size });
  }
  if (d.licenseFile && !existsSync(join(dir, d.licenseFile))) throw new Error('许可证缺失：' + d.licenseFile);
  models.push({
    key: `${d.key}-${main.sha256.slice(0, 8)}`,
    featureId: d.featureId,
    version: d.version,
    file: d.file,
    sha256: main.sha256,
    size: main.size,
    sourceType: 'builtin',
    license: d.license,
    // allowed = 可进对外 Release 档；pending = 链条未闭合只能自用；blocked = 禁止再分发。
    // check-asar 与档位打包以此为唯一门禁来源。
    redistribution: d.redistribution,
    ...(d.licenseFile ? { licenseFile: d.licenseFile } : {}),
    ...(dataFiles.length ? { dataFiles } : {}),
    upstream: d.upstream,
    note: d.note,
  });
}

const manifest = {
  version: 1,
  note: 'LumEdit 内置 AI 模型，随包分发、无需下载、不计入用户数据占用、不可删除。key=featureId@version-sha256前8。dataFiles 为 ONNX 外部权重，必须与主文件同目录且文件名不可改。',
  models,
};
writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf-8');
for (const m of models) {
  console.log(`${m.featureId.padEnd(18)} ${(m.size / 1048576).toFixed(1).padStart(7)}MB  key=${m.key}  sha=${m.sha256.slice(0, 16)}…`);
  for (const df of m.dataFiles ?? []) console.log(`${' '.repeat(18)} ${(df.size / 1048576).toFixed(1).padStart(7)}MB  data=${df.file}`);
}
console.log('manifest.json written:', models.length, 'models');
