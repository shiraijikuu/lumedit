# Color-match smoke fixtures

`before.jpg` 与 `after.jpg` 由 `generate.mjs` 使用固定随机种子和确定性暖色分级生成，不包含外部照片、人物、品牌素材或仓外依赖。

重新生成：

```sh
node test/fixtures/color-match/generate.mjs
```

两张图均为 160×160 JPEG，供 `test/smoke/node-smoke.ts` 验证 JPEG 解码、追色 LUT 逐像素处理和处理后的 Lab 统计收敛。断言阈值与使用外部样张时保持一致。
