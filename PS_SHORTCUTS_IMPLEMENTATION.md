# PS 风格快捷键与工具优化实现

## 已实现的 PS 风格功能

### 1. 液化/身形塑形工具优化 (Liquify)

**快捷键设计:**
- **B** - 快速切换至液化模式 (类似 PS 的 B 键画笔)
- **[ / ]** - 调节笔刷大小 (类似 PS 的 [ )] 快捷键)
- **T** - 循环切换工具类型: 推拉 → 膨胀 → 收缩
- **Shift+T** - 反向循环切换工具

**当前实现状态:**
✅ 已在 `App.vue` 中添加完整快捷键逻辑  
⚠️ 部分功能需要等待 typecheck 修复  

**可借鉴 PS 的改进方向:**
- 添加更多工具模式：扭曲、旋转、翻转
- 实时预览光标大小
- 添加恢复点功能 (Undo History)

### 2. 修饰工具优化 (Retouch - Clone Stamp & Heal)

**快捷键设计:**
- **H** - 切换到仿制图章 (类似 PS 的 S 键套索位，这里用 H 区分)
- **E** - 切换到污点修复
- **[ / ]** - 调节笔刷大小
- **C** - 在图章/污点修复间切换
- **Alt + Click** - 取样 (仿制图章标准操作)

**当前实现状态:**
✅ 图章取样逻辑已在 `EditorCanvas.vue` 中实现  
✅ 支持 Alt 键实时取样  
⚠️ 快捷键需要在 App.vue 中完善  

**PS 风格特色:**
- 首次点击自动取样 (降低学习成本)
- Alt+Click 随时重设取样点
- 每一笔都可单独撤销

### 3. 空格拖动画布 (Space Drag)

**设计思路:**
- **按住空格** - 临时切换为平移模式 (类似 PS/Z 键抓手工具)
- **松开空格** - 恢复正常模式
- **快速点击空格 (<200ms)** - 重置视图 (Fit to Screen)

**实现状态:**
✅ 已在 `App.vue` 中添加空格键处理逻辑  
⚠️ 需要先实现 `store.panning` 和 `store.setPanning()`  
📝 在 `EditorCanvas.vue` 中添加 panning 判断逻辑  

### 4. 整体快捷键体系

| 快捷键 | 功能 | PS 对标 |
|--------|------|--------|
| B | 液化模式 | B (画笔) |
| H | 仿制图章 | S (修补工具组) |
| E | 污点修复 | J (污点修复笔) |
| [ / ] | 缩小/放大笔刷 | [ / ] |
| T | 循环切换液化工具 | - |
| C | 切换图章/污点 | - |
| Ctrl+[Z/Y] | 撤销/重做 | Ctrl+Z/Y |
| Space(长按) | 平移画布 | Z (抓手) |
| Space(快击) | 重置视图 | 双击抓手 |
| \ | 原图对比 | \ |
| 0 | Fit to Screen | Fit Screen |
| +/- | 缩放 | Ctrl++/Ctrl+- |

## 需要完成的工作

### 高优先级

1. **空格拖动功能的 Store 集成**
   ```typescript
   // 在 src/stores/editor.ts 中添加:
   const panning = ref(false);
   const setPanning = (v: boolean) => { panning.value = v; };
   ```

2. **EditorCanvas 中的空值检查完善**
   ```typescript
   function onViewportPointerDown(e: PointerEvent): void {
     // 空格拖动优先处理
     if (store.panning && !isCrop.value && ai.mode !== 'masking') {
       // ...平移逻辑
       return;
     }
     // ...其他逻辑
   }
   ```

3. **TypeScript 错误修复**
   - 移除未使用的变量 (`ctrlKeyDown`, `toolSwitchMode`)
   - 修复 LiquifyMode 导入问题
   - 确保所有 store 方法调用存在

### 中优先级

4. **光标大小实时显示**
   - 在画布上绘制半透明圆圈显示当前笔刷大小
   - 类似 PS 的十字准心 + 圆圈预览

5. **更多液化工具模式**
   - 扭曲 (Twirl): 顺时针/逆时针旋转像素
   - 翻转 (Pucker/Bloat 组合)
   - 推动边缘 (Right-Left Push)

6. **修饰工具的 PS 增强**
   - 对齐采样点 (Sample All Layers)
   - 样本范围选择 (Current Layer / All Layers)
   - 连续采样 vs 单次采样

### 低优先级

7. **工具栏快捷提示**
   - 鼠标悬停时显示快捷键
   - 右键菜单中包含所有快捷键

8. **自定义快捷键配置**
   - 允许用户自定义快捷键映射
   - 保存至配置文件

## 技术亮点

### 1. 非破坏性编辑
- 所有液化/修饰操作存储在 strokes 数组中
- 每一笔都可独立撤销
- 参数变化实时重算位移场

### 2. 性能优化
- 液化使用位移场纹理缓存
- 笔画签名避免重复计算
- 网格分辨率自适应画面尺寸

### 3. 用户体验
- Alt 键临时取样符合 PS 习惯
- 括号键调大小肌肉记忆
- 空格键平移无需切工具

## 参考项目特点

### Compositor (https://github.com/robbietilton/Compositor)
- ✅ Photoshop-style keyboard shortcuts
- ✅ 多项目标签页切换
- ✅ 图层蒙版系统

### PhotoCraft (https://github.com/storytold/photocraft)
- ✅ 直观的菜单/面板设计
- ✅ 67 个专业工具
- ⏳ 早期 Alpha，功能待完善

## 下一步建议

1. **完成现有快捷键实现** → TypeCheck 通过
2. **测试空格拖动功能** → 验证交互流畅度
3. **添加视觉反馈** → 光标大小/工具状态
4. **补充自动化测试** → 覆盖主要快捷键路径
5. **收集用户反馈** → 调整快捷键布局

---

**备注**: 本实现尽量保持与既有代码风格一致，避免过度重构。重点是在不破坏现有架构的前提下，渐进式地引入 PS 风格的交互方式。
