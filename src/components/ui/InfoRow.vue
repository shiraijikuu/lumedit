<template>
  <div class="info-row">
    <span class="ir-label">{{ label }}</span>
    <span class="ir-value" :title="value">{{ value }}</span>
  </div>
</template>

<script setup lang="ts">
defineProps<{ label: string; value: string }>();
</script>

<style scoped>
.info-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
  padding: 7px 2px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
}
.info-row:last-child {
  border-bottom: none;
}
.ir-label {
  font-size: 11.5px;
  color: var(--txt-2);
  flex-shrink: 0;
}
.ir-value {
  font-size: 11.5px;
  color: var(--txt-1);
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
