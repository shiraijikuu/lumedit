# 侧栏两版本切换说明

> **你的正常版本没有被改动。** 当前 `src/components/RightPanel.vue` = 原版（18 个平级 tab）。
> 测试版（5 大类分组）单独放在本目录，需要时手动替换即可。

---

## 一、两个版本

| 版本 | 文件 | 校验特征 |
|---|---|---|
| **测试版** | `RightPanel.5cats.vue` | `cats=5, tab数=0` |
| 测试版（旧名，同内容） | `RightPanel.vue` | `cats=5, tab数=0` |
| **正常版** | `RightPanel.18tabs.vue` | `cats=0, tab数=18` |
| 正常版（旧名，同内容） | `RightPanel.stable.vue` | `cats=0, tab数=18` |
| 补丁 | `rightpanel.patch` | 测试版相对 build 10 基线的完整 diff |

> ⚠️ **文件名陷阱**：本目录里的 `RightPanel.vue` 是**测试版**，不是正常版。
> 建议一律用 `.5cats` / `.18tabs` 后缀的两个文件名，不靠记忆。
>
> 判断当前生效版本：
> ```bash
> grep -c cats src/components/RightPanel.vue    # 0=正常版，5=测试版
> ```

---

## 二、切换命令

### 切到测试版（5 大类）

```bash
cp "E:/codex/lumedit/docs/ui-prototype/sidebar-v2/RightPanel.5cats.vue" "E:/codex/lumedit/src/components/RightPanel.vue"
```

### 切回正常版（18 tab）

```bash
cp "E:/codex/lumedit/docs/ui-prototype/sidebar-v2/RightPanel.18tabs.vue" "E:/codex/lumedit/src/components/RightPanel.vue"
```

PowerShell 版：

```powershell
Copy-Item "E:\codex\lumedit\docs\ui-prototype\sidebar-v2\RightPanel.5cats.vue" "E:\codex\lumedit\src\components\RightPanel.vue" -Force
Copy-Item "E:\codex\lumedit\docs\ui-prototype\sidebar-v2\RightPanel.18tabs.vue" "E:\codex\lumedit\src\components\RightPanel.vue" -Force
```

切换后跑一次类型检查确认没问题：

```bash
npm run typecheck
```

---

## 三、测试版做了什么（只改位置，不改外观）

```
18 个平级 tab  →  5 大类
```

| 大类 | 收纳的旧 tab |
|---|---|
| 调色 | adjust / primary / colorPad / lut / match / colorWarp |
| 效果 | filter / effectsPlus |
| 修正 | geometry / lens / raw |
| 合成 | blend / watermark |
| 输出 | export / batch / ai / plugins / library |

**功能保全（脚本核对 7/7）**：

- 23 个面板组件一个不少
- 每个面板都用 `v-show`（切大类不卸载组件，滑块 / 折叠 / 输入状态全保留）
- 18 个旧 tab 都能通过某大类访问
- AI 档门控 3 处完整（Relight / FaceRefine / Ai）
- `lumedit:tab` 自定义事件兼容（AI 面板跳插件页等逻辑不断）
- `social-bar`（作者主页 + 抖音/哔哩哔哩/GitHub）保留
- basic tier 自动跳过 `ai` 分组

**外观零改动**：tab 字号 `11.5px` / `padding: 5px 0`、配色、圆角、玻璃模糊全部沿用原版令牌。
`SliderRow.vue`（滑块数值框）已完全回退到原版（`git diff` 为空）。

---

## 四、⚠️ 重要：不要用 git 操作来切换

当前仓库状态：

```
分支：main
最近 commit：0af0a06 release: LumEdit v0.5.0 build 10   ← 基线停在 build 10
未提交改动：139 个文件（build 11~21 的全部工作）
```

**所以绝对不要执行下面这些命令**——它们会把文件退回 build 10，丢掉 build 11~21 的工作
（YuNet 人脸检测、液化、频率分离磨皮等）：

```bash
git checkout -- src/components/RightPanel.vue   # ✗ 危险：退回 build 10
git restore src/components/RightPanel.vue       # ✗ 危险：同上
git stash                                        # ✗ 危险：会暂存 139 个文件
```

**只用上面的 `cp` 命令切换。** 那两个 `.vue` 文件是完整副本，不依赖 git。

---

## 五、建议（可选）

如果想长期安全地保留两条线，建议先把当前工作提交成一个 commit 或新分支，
这样基线就从 build 10 前移到 build 21，之后再用 git 切换就安全了：

```bash
# 先看清楚要提交什么
git status

# 确认无误后（这不会丢任何东西，只是给当前状态拍个快照）
git add -A && git commit -m "wip: build 11~21（YuNet 人脸检测 / 液化 / 频率分离磨皮等）"
```

提交之后，就可以安全地使用 `git checkout` / `git stash` / 分支了。
**这一步要不要做由你决定，我没替你执行。**
