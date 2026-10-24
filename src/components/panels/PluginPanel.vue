<template>
  <div class="plug">
    <!-- 数据目录 -->
    <div class="panel-section">
      <div class="panel-title">{{ t('plugins.dataDir') }}</div>
      <p class="data-root" :title="info?.root ?? ''">{{ info?.root ?? '…' }}</p>
      <p class="group-label">
        {{ t('plugins.mode.' + (info?.mode ?? 'default')) }}
        <template v-if="usage">· {{ formatBytes(usage.dataRoot ?? 0) }}</template>
      </p>
      <div class="btn-row">
        <button type="button" class="ghost-btn" @click="openRoot">{{ t('plugins.openDir') }}</button>
        <button type="button" class="ghost-btn" @click="changeDir">{{ t('plugins.changeDir') }}</button>
      </div>
      <p class="hint">{{ t('plugins.restartHint') }}</p>
    </div>

    <!-- 空间占用 -->
    <div class="panel-section">
      <div class="panel-title">
        {{ t('plugins.storageUsage') }}
        <button type="button" class="mini-btn" @click="refresh">{{ t('plugins.refresh') }}</button>
      </div>
      <div class="usage-total">{{ formatBytes(usage?.total ?? 0) }}</div>
      <div class="usage-list" v-if="usage">
        <div class="usage-row" v-for="row in sortedUsage" :key="row[0]">
          <span :title="dirHint(row[0])">{{ dirName(row[0]) }}</span>
          <span class="usage-bytes">{{ formatBytes(row[1].bytes) }}</span>
        </div>
      </div>
      <button v-if="anyAiFeatureUsable()" type="button" class="danger-btn" @click="clearModels">{{ t('plugins.clearModels') }}</button>
    </div>

    <!-- 已安装插件 -->
    <div class="panel-section">
      <div class="panel-title">
        {{ t('plugins.installed') }}
        <button type="button" class="mini-btn" @click="rescan">{{ t('plugins.rescan') }}</button>
      </div>

      <div class="plugin-card builtin" v-if="anyAiFeatureUsable()">
        <div class="plugin-head">
          <span class="plugin-name">✨ {{ t('plugins.builtinAi') }}</span>
          <span class="plugin-tag ok">{{ t('plugins.builtinTag') }}</span>
        </div>
        <p class="plugin-desc">{{ t('plugins.builtinAiDesc') }}</p>
      </div>

      <p v-if="!scanned.length" class="hint">{{ t('plugins.noExternal') }}</p>
      <div class="plugin-card" v-for="p in scanned" :key="p.id">
        <div class="plugin-head">
          <span class="plugin-name">{{ p.manifest?.name ?? p.id }}</span>
          <span class="plugin-tag" :class="statusClass(p.status)">{{ t('plugins.status.' + p.status) }}</span>
        </div>
        <p class="plugin-desc">
          {{ p.manifest?.version ?? '' }}
          <span v-if="p.error" class="plugin-err">· {{ p.error }}</span>
        </p>
      </div>

      <button type="button" class="ghost-btn" @click="diagnose">{{ t('plugins.diagnose') }}</button>
      <div v-if="issues.length" class="issue-list">
        <div class="issue-row" v-for="(it, i) in issues" :key="i">
          <span class="issue-code">{{ it.code }}</span>
          <span class="issue-id">{{ it.id }}</span>
          <span class="issue-fix" :class="{ muted: !it.repairable }">
            {{ it.repairable ? t('plugins.repairable') : t('plugins.notRepairable') }}
          </span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { t } from '@/i18n';
import { anyAiFeatureUsable } from '@/tier';
import type {
  DataInfo,
  StorageUsage,
  DirSizeInfo,
  ScannedPlugin,
  DiagnosticIssue,
} from '@/shared/pluginTypes';

const info = ref<DataInfo | null>(null);
const usage = ref<StorageUsage | null>(null);
const scanned = ref<ScannedPlugin[]>([]);
const issues = ref<DiagnosticIssue[]>([]);

const sortedUsage = computed<Array<[string, DirSizeInfo]>>(() => {
  if (!usage.value?.byDir) return [];
  return Object.entries(usage.value.byDir).sort((a, b) => b[1].bytes - a[1].bytes);
});

function formatBytes(n: number): string {
  if (n >= 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
  return n + ' B';
}
function dirName(key: string): string {
  const v = t('plugins.dir.' + key);
  return v.startsWith('plugins.dir.') ? key : v;
}
/** 悬停提示：说明这一行的占用来自哪里。不占版面，只在 title 里。 */
function dirHint(key: string): string {
  const v = t('plugins.hint.' + key);
  return v.startsWith('plugins.hint.') ? '' : v;
}
function statusClass(status: string): string {
  return status === 'ok' ? 'ok' : status === 'unregistered' ? 'warn' : 'bad';
}

async function refresh(): Promise<void> {
  try {
    info.value = (await window.api.data.info()) as DataInfo;
    usage.value = (await window.api.data.usage()) as StorageUsage;
  } catch (e) {
    alert((e as Error).message);
  }
}
async function openRoot(): Promise<void> {
  await window.api.data.openDir();
}
async function changeDir(): Promise<void> {
  const dir = await window.api.data.pickCustom();
  if (!dir) return;
  const r = await window.api.data.setCustom(dir);
  if (r && r.ok === false) {
    alert(r.error ?? t('plugins.changeFailed'));
    return;
  }
  alert(t('plugins.restartNeeded'));
  await refresh();
}
async function clearModels(): Promise<void> {
  if (!confirm(t('plugins.clearConfirm'))) return;
  try {
    await window.api.data.clearModels();
    await refresh();
  } catch (e) {
    alert((e as Error).message);
  }
}
async function rescan(): Promise<void> {
  try {
    scanned.value = (await window.api.plugins.scan()) as ScannedPlugin[];
  } catch (e) {
    alert((e as Error).message);
  }
}
async function diagnose(): Promise<void> {
  try {
    issues.value = (await window.api.plugins.diagnose()) as DiagnosticIssue[];
    if (!issues.value.length) alert(t('plugins.noIssue'));
  } catch (e) {
    alert((e as Error).message);
  }
}

onMounted(() => {
  void refresh();
  void rescan();
});
</script>

<style scoped>
.plug {
  padding-bottom: 8px;
}
.data-root {
  font-size: 11px;
  line-height: 1.4;
  word-break: break-all;
  opacity: 0.75;
  margin: 4px 0;
  font-family: ui-monospace, monospace;
}
.btn-row {
  display: flex;
  gap: 8px;
}
.ghost-btn {
  flex: 1;
  padding: 8px;
  border-radius: 10px;
  border: 1px solid rgba(120, 120, 128, 0.28);
  background: transparent;
  font-size: 12px;
  cursor: pointer;
}
.ghost-btn:hover {
  background: rgba(120, 120, 128, 0.1);
}
.mini-btn {
  border: none;
  background: rgba(120, 120, 128, 0.16);
  border-radius: 8px;
  padding: 3px 10px;
  font-size: 11px;
  cursor: pointer;
}
.usage-total {
  font-size: 22px;
  font-weight: 700;
  margin: 4px 0 8px;
}
.usage-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 10px;
}
.usage-row {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  opacity: 0.8;
}
.usage-bytes {
  font-variant-numeric: tabular-nums;
}
.danger-btn {
  width: 100%;
  padding: 9px;
  border-radius: 10px;
  border: 1px solid rgba(255, 69, 58, 0.4);
  color: #ff453a;
  background: transparent;
  font-size: 13px;
  cursor: pointer;
}
.danger-btn:hover {
  background: rgba(255, 69, 58, 0.1);
}
.plugin-card {
  border-radius: 12px;
  padding: 10px 12px;
  background: var(--panel-card, rgba(120, 120, 128, 0.12));
  margin-bottom: 8px;
}
.plugin-card.builtin {
  background: rgba(10, 132, 255, 0.1);
}
.plugin-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.plugin-name {
  font-size: 13px;
  font-weight: 600;
}
.plugin-tag {
  font-size: 10px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(120, 120, 128, 0.2);
}
.plugin-tag.ok {
  background: rgba(52, 199, 89, 0.2);
  color: #34c759;
}
.plugin-tag.warn {
  background: rgba(255, 159, 10, 0.2);
  color: #ff9f0a;
}
.plugin-tag.bad {
  background: rgba(255, 69, 58, 0.2);
  color: #ff453a;
}
.plugin-desc {
  font-size: 11px;
  opacity: 0.65;
  margin: 4px 0 0;
}
.plugin-err {
  color: #ff453a;
}
.issue-list {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.issue-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  padding: 6px 8px;
  border-radius: 8px;
  background: rgba(255, 159, 10, 0.1);
}
.issue-code {
  font-weight: 700;
}
.issue-id {
  flex: 1;
  opacity: 0.7;
}
.issue-fix {
  color: #0a84ff;
  cursor: pointer;
}
</style>
