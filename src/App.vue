<template>
  <div class="electron-window-wrap" @dragover.prevent @drop.prevent="onDrop">
    <div class="electron-window-inner">
      <CustomTitleBar app-title="LumEdit" />
      <div class="app-content-clip">
        <div class="app">
          <TopBar
            @check-update="manualCheck"
            @open-about="aboutOpen = true"
            @open-exif="exifOpen = true"
            @open-agent="agentOpen = true"
            @open-shortcuts="shortcutsOpen = true"
          />
          <main class="workspace">
            <EditorCanvas />
            <RightPanel />
          </main>
          <FilmStrip v-if="store.sessionImages.length > 1" />
          <StatusBar @check-update="manualCheck" />
        </div>
      </div>
      <!-- 弹窗 / Toast / 进度：inner 内、clip 外，fixed 相对玻璃窗口居中，不被裁剪 -->
      <AboutModal :open="aboutOpen" @close="aboutOpen = false" />
      <ExifModal :open="exifOpen" @close="exifOpen = false" />
      <AgentAccessDialog :open="agentOpen" @close="agentOpen = false" />
      <ShortcutsModal :open="shortcutsOpen" @close="shortcutsOpen = false" />
      <RawDevelopDialog @confirm="store.confirmRawDraft" @cancel="store.cancelRawDraftOpen" />
      <AiProgressBar v-if="IS_AI_TIER" />
      <SessionRestoreDialog
        :open="sessionPrompt !== null"
        :name="sessionPrompt?.name ?? ''"
        @yes="onRestoreYes"
        @no="onRestoreNo"
      />
      <Toaster />
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import CustomTitleBar from './components/CustomTitleBar.vue';
import TopBar from './components/TopBar.vue';
import StatusBar from './components/StatusBar.vue';
import RightPanel from './components/RightPanel.vue';
import EditorCanvas from './components/EditorCanvas.vue';
import AboutModal from './components/AboutModal.vue';
import ExifModal from './components/ExifModal.vue';
import AgentAccessDialog from './components/AgentAccessDialog.vue';
import ShortcutsModal from './components/ShortcutsModal.vue';
import RawDevelopDialog from './components/RawDevelopDialog.vue';
import SessionRestoreDialog from './components/SessionRestoreDialog.vue';
import FilmStrip from './components/FilmStrip.vue';
import Toaster from './components/ui/Toaster.vue';
import AiProgressBar from './components/ui/AiProgressBar.vue';
import { useEditorStore } from './stores/editor';
import { useUpdate } from './composables/useUpdate';
import { getLocale } from './i18n';
import { IS_AI_TIER } from './tier';

const store = useEditorStore();
const { checkNow } = useUpdate();
const aboutOpen = ref(false);
const shortcutsOpen = ref(false);
const exifOpen = ref(false);
const agentOpen = ref(false);
/** 启动时探查到的「上次未关闭的编辑会话」，非 null 则弹窗询问是否恢复 */
const sessionPrompt = ref<{ path: string; name: string } | null>(null);

function manualCheck(): void {
  void checkNow(false);
}

// ---------- 全局快捷键 ----------

function onKeydown(e: KeyboardEvent): void {
  const ctrl = e.ctrlKey || e.metaKey;
  const tag = (e.target as HTMLElement)?.tagName;
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  
  // 空格：只阻止默认滚动行为，不绑定任何功能（避免误触重置视图/平移）
  if (e.key === ' ' && !typing) {
    e.preventDefault();
    return;
  }
  
  // 仿制图章/污点修复：Alt 键取样（PS 风格）
  if (e.altKey && !typing && store.retouchActive) {
    e.preventDefault();
    return;
  }
  
  // 液化/修饰工具快速切换 (Shift + T/C循环切换工具类型)
  if (!ctrl && !typing) {
    if (store.liquifyActive) {
      if (e.key === '[') {
        e.preventDefault();
        // 笔刷直径（文档像素）：小笔刷按 1px 步进，大笔刷按比例，避免 1000px 时一格太粗
        const cur = store.liquifyBrushSize;
        store.setLiquifyBrushSize(cur <= 10 ? Math.max(1, cur - 1) : Math.round(cur * 0.9));
        return;
      }
      if (e.key === ']') {
        e.preventDefault();
        const cur = store.liquifyBrushSize;
        store.setLiquifyBrushSize(cur < 10 ? cur + 1 : Math.min(15000, Math.round(cur * 1.1)));
        return;
      }
    }
    
    if (!typing && store.retouchActive) {
      // 括号键调节图章半径
      if (e.key === '[') {
        e.preventDefault();
        store.setRetouchRadius(Math.max(0.005, store.retouchRadius - 0.005));
        return;
      }
      if (e.key === ']') {
        e.preventDefault();
        store.setRetouchRadius(Math.min(1.5, store.retouchRadius + 0.005));
        return;
      }
    }
    
    // 工具切换快捷键（PS 风格：B=液化，H=图章，E=污点修复）
    if (!typing && !ctrl && !e.altKey) {
      if (e.key.toLowerCase() === 'b' && !store.liquifyActive && !store.retouchActive) {
        e.preventDefault();
        store.toggleLiquifyActive();
        return;
      }
      if (e.key.toLowerCase() === 'h' && !store.retouchActive) {
        e.preventDefault();
        store.toggleRetouchActive();
        store.setRetouchKind('clone');
        return;
      }
      if (e.key.toLowerCase() === 'e' && !store.retouchActive) {
        e.preventDefault();
        store.toggleRetouchActive();
        store.setRetouchKind('heal');
        return;
      }
    }
    
    // 液化工具类型切换（T 键循环切换）
    if (store.liquifyActive) {
      if (e.key.toLowerCase() === 't') {
        e.preventDefault();
        const current = store.liquifyTool;
        type LiquifyMode = 'push' | 'bloat' | 'pucker';
        const modes: LiquifyMode[] = ['push', 'bloat', 'pucker'];
        const nextIdx = (modes.indexOf(current) + 1) % modes.length;
        store.setLiquifyTool(modes[nextIdx]);
        return;
      }
    }
    
    // 修饰工具类型切换（C 键在 clone/heal 间切换）
    if (store.retouchActive) {
      if (e.key.toLowerCase() === 'c') {
        e.preventDefault();
        const newKind = store.retouchKind === 'clone' ? 'heal' : 'clone';
        store.setRetouchKind(newKind);
        return;
      }
    }
  }
  
  if (ctrl && e.key.toLowerCase() === 'o' && e.shiftKey) {
    e.preventDefault();
    void store.openProjectFile();
  } else if (ctrl && e.altKey && e.key.toLowerCase() === 'c' && !typing) {
    e.preventDefault();
    store.copyEdits();
  } else if (ctrl && e.altKey && e.key.toLowerCase() === 'v' && !typing) {
    e.preventDefault();
    store.pasteEdits();
  } else if (ctrl && e.shiftKey && e.key.toLowerCase() === 'c' && !typing) {
    e.preventDefault();
    void store.copyToClipboard();
  } else if (e.key.toLowerCase() === 'j' && !typing && !ctrl && !e.altKey) {
    e.preventDefault();
    store.toggleClipWarn();
  } else if (ctrl && e.key.toLowerCase() === 'o' && !typing) {
    e.preventDefault();
    void store.openPicker();
  } else if (ctrl && e.key.toLowerCase() === 's') {
    e.preventDefault();
    void store.saveProjectFile();
  } else if (ctrl && e.key.toLowerCase() === 'e') {
    e.preventDefault();
    void store.exportCurrent();
  } else if (ctrl && e.key.toLowerCase() === 'z' && !typing) {
    e.preventDefault();
    store.undoEdit();
  } else if (ctrl && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z')) && !typing) {
    e.preventDefault();
    store.redoEdit();
  } else if (e.key === '\\' && !typing) {
    store.setShowOriginal(true);
  } else if (e.key === '0' && !typing) {
    store.resetView();
  } else if ((e.key === '=' || e.key === '+') && !typing) {
    store.zoomBy(1.2);
  } else if (e.key === '-' && !typing) {
    store.zoomBy(1 / 1.2);
  }
}

function onKeyup(e: KeyboardEvent): void {
  if (e.key === '\\') store.setShowOriginal(false);
}

// ---------- 原生菜单动作 ----------
function onMenuAction(action: string): void {
  switch (action) {
    case 'open':
    case 'open-image': void store.openPicker(); break;
    case 'open-lut': void store.importUserLuts(); break;
    case 'open-project': void store.openProjectFile(); break;
    case 'save-project': void store.saveProjectFile(); break;
    case 'export': void store.exportCurrent(); break;
    case 'undo': store.undoEdit(); break;
    case 'redo': store.redoEdit(); break;
    case 'zoom-in': store.zoomBy(1.2); break;
    case 'zoom-out': store.zoomBy(1 / 1.2); break;
    case 'fit':
    case 'fit-view': store.resetView(); break;
    case 'check-update': manualCheck(); break;
    case 'shortcuts': shortcutsOpen.value = true; break;
    case 'about': aboutOpen.value = true; break;
    default:
      if (action.startsWith('recent:')) {
        const idx = Number(action.slice(7));
        if (Number.isInteger(idx)) void store.openRecent(idx);
      }
  }
}

async function onDrop(e: DragEvent): Promise<void> {
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  // Electron 33：拖拽 File 不带 path，用 webUtils 取真实绝对路径，回退到文件名
  const absPath = window.api?.getPathForFile?.(file) || file.name;
  const buffer = await file.arrayBuffer();
  // 用户主动拖入 = 手势授权该路径，保证最近打开 / 会话恢复 / 叠加层 / 导出能按路径重读
  await window.api?.grantDragRead?.(absPath);
  // 统一路由：RAW 先进开发窗口，其余直接进主编辑器
  await store.openSource(absPath, file.name, 'drop', { buffer });
}

let removeMenuListener: (() => void) | null = null;
let removeWmListener: (() => void) | null = null;

onMounted(() => {
  window.addEventListener('keydown', onKeydown);
  window.addEventListener('keyup', onKeyup);
  // 把持久化的界面语言同步到主进程，重建对应语言的原生菜单
  void window.api?.setLocale?.(getLocale());
  // 载入用户自建 LUT 库（命名/分类/持久化）
  void store.loadUserLuts();
  if (window.api?.onMenuAction) {
    removeMenuListener = window.api.onMenuAction(onMenuAction);
  }
  // camera-watermark 工作室「应用」回传
  if (window.api?.onCwmApplied) {
    removeWmListener = window.api.onCwmApplied((payload) => {
      store.applyCwmResult(payload);
    });
  }
  // 启动 5 秒后静默检查更新（对齐 camera-watermark）
  window.setTimeout(() => void checkNow(true), 5000);
  // 先轻量探查：有上次会话就弹窗让用户决定是否恢复。
  // 直接 restoreSession() 会把大图读进内存，用户若选「不恢复」就白读一次。
  void checkPendingSession();
  // 恢复上次编辑会话（图片 + 全部参数）—— 由用户在弹窗中选择
  // void store.restoreSession();
});

/** 探查上次编辑会话（轻量：只检查 session.json 是否存在） */
async function checkPendingSession(): Promise<void> {
  try {
    const pending = await window.api?.session?.peek?.();
    if (pending) {
      console.log('[App] 发现未完成的会话:', pending);
      sessionPrompt.value = pending;
    } else {
      console.log('[App] 未发现未完成的会话');
    }
  } catch (err) {
    console.warn('[App] 会话探查失败:', err);
    /* 探查失败：当作无会话，保持空画布 */
  }
}

/** 用户选择「继续编辑」：真正加载图片与参数 */
async function onRestoreYes(): Promise<void> {
  sessionPrompt.value = null;
  await store.restoreSession();
}

/** 用户选择「不，新建」：清除会话文件，下次启动也是干净画布 */
async function onRestoreNo(): Promise<void> {
  sessionPrompt.value = null;
  try {
    await window.api?.session?.clear?.();
  } catch {
    /* 清除失败静默：下次启动会再问一次 */
  }
}

onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown);
  window.removeEventListener('keyup', onKeyup);
  removeMenuListener?.();
  removeWmListener?.();
});
</script>

<style scoped>
.app {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: transparent;
}
.workspace {
  flex: 1;
  display: flex;
  min-height: 0;
  min-width: 0;
}
</style>
