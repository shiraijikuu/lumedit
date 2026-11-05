<template>
  <div class="filmstrip glass">
    <!-- 筛选：一次导入几十张时，光靠肉眼翻缩略图挑不出来 -->
    <div class="fs-tools">
      <button
        v-for="f in FILTERS"
        :key="f.v"
        class="fs-chip"
        :class="{ active: store.filmFilter === f.v }"
        :title="t(f.labelKey)"
        @click="store.filmFilter = f.v"
      >
        {{ t(f.labelKey) }}
      </button>
    </div>

    <div class="fs-scroll">
      <div
        v-for="{ it, i } in store.visibleSessionImages"
        :key="it.path + i"
        class="thumb"
        :class="{ current: it.path === store.imagePath, picked: markOf(it).flag === 'pick', rejected: markOf(it).flag === 'reject' }"
        :title="it.name"
        @click="store.openSessionImage(i)"
      >
        <img :src="it.thumb" alt="" draggable="false" />

        <!-- 旗标：无 → 留用 → 排除 → 无 -->
        <button
          class="flag"
          :class="{ on: markOf(it).flag !== null }"
          :title="flagTitle(it)"
          @click.stop="store.cycleFlag(it.path, it.name)"
        >
          {{ markOf(it).flag === 'reject' ? '✕' : '⚑' }}
        </button>

        <button class="rm" :title="t('filmstrip.remove')" @click.stop="store.removeSessionImage(i)">
          <svg viewBox="0 0 12 12" width="9" height="9" aria-hidden="true">
            <path d="M2.5 2.5 L9.5 9.5 M9.5 2.5 L2.5 9.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" fill="none" />
          </svg>
        </button>

        <div class="stars" :class="{ always: markOf(it).rating > 0 }">
          <button
            v-for="n in 5"
            :key="n"
            class="star"
            :class="{ on: n <= markOf(it).rating }"
            :title="t('filmstrip.ratingTitle', { v: n })"
            @click.stop="store.setRating(it.path, it.name, n)"
          >
            ★
          </button>
        </div>
      </div>

      <div v-if="store.visibleSessionImages.length === 0" class="fs-empty">
        {{ t('filmstrip.emptyFiltered') }}
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useEditorStore } from '@/stores/editor';
import { t } from '@/i18n';

const store = useEditorStore();

const FILTERS = [
  { v: 'all' as const, labelKey: 'filmstrip.filterAll' },
  { v: 'pick' as const, labelKey: 'filmstrip.filterPick' },
  { v: 'rated3' as const, labelKey: 'filmstrip.filterRated' },
  { v: 'reject' as const, labelKey: 'filmstrip.filterReject' },
];

type Thumb = { path: string; name: string };

function markOf(it: Thumb) {
  return store.markOf(it.path, it.name);
}

function flagTitle(it: Thumb): string {
  const f = markOf(it).flag;
  if (f === 'pick') return t('filmstrip.flagPick');
  if (f === 'reject') return t('filmstrip.flagReject');
  return t('filmstrip.flagNone');
}
</script>

<style scoped>
.filmstrip {
  display: flex;
  align-items: stretch;
  gap: 10px;
  padding: 8px 12px;
  flex: none;
  min-height: 0;
}
.fs-tools {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: none;
  justify-content: center;
}
.fs-chip {
  border: none;
  border-radius: 5px;
  padding: 2px 7px;
  font-size: 10.5px;
  line-height: 1.5;
  background: rgba(255, 255, 255, 0.07);
  color: inherit;
  cursor: pointer;
  white-space: nowrap;
  opacity: 0.65;
}
.fs-chip:hover {
  opacity: 1;
}
.fs-chip.active {
  background: var(--accent, #5aa0ff);
  color: #fff;
  opacity: 1;
}
.fs-scroll {
  display: flex;
  align-items: center;
  gap: 8px;
  overflow-x: auto;
  min-width: 0;
  flex: 1;
}
.thumb {
  position: relative;
  flex: none;
  width: 72px;
  height: 54px;
  border-radius: 6px;
  overflow: hidden;
  border: 2px solid transparent;
  cursor: pointer;
  background: rgba(255, 255, 255, 0.06);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
}
.thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.thumb.current {
  border-color: var(--accent);
}
.thumb.picked {
  box-shadow: inset 0 0 0 2px rgba(120, 220, 140, 0.85);
}
.thumb.rejected {
  opacity: 0.45;
}
.thumb.rejected img {
  filter: grayscale(1);
}
.thumb .rm {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 16px;
  height: 16px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.6);
  color: #fff;
  display: none;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.thumb:hover .rm {
  display: flex;
}
.flag {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  font-size: 9px;
  line-height: 1;
  display: none;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.flag.on {
  display: flex;
  background: rgba(120, 220, 140, 0.9);
  color: #123;
}
.thumb:hover .flag {
  display: flex;
}
.stars {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  display: none;
  justify-content: center;
  gap: 1px;
  padding: 1px 0 2px;
  background: linear-gradient(to top, rgba(0, 0, 0, 0.72), rgba(0, 0, 0, 0));
}
.stars.always,
.thumb:hover .stars {
  display: flex;
}
.star {
  border: none;
  background: transparent;
  padding: 0 1px;
  font-size: 9px;
  line-height: 1;
  color: rgba(255, 255, 255, 0.45);
  cursor: pointer;
}
.star.on {
  color: #ffcf5a;
}
.fs-empty {
  font-size: 11.5px;
  opacity: 0.5;
  padding: 0 8px;
}
</style>
