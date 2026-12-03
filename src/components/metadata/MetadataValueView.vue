<script setup lang="ts">
import { computed } from 'vue';
import { tr } from '../../i18n';
import type { MetadataValue } from '../../services/contracts';

const props = defineProps<{ value: MetadataValue }>();
const children = computed(() =>
  props.value !== null && typeof props.value === 'object' ? Object.entries(props.value) : null,
);
</script>
<template>
  <details v-if="children" class="metadata-value-tree">
    <summary>{{ Array.isArray(value) ? tr('数组') : tr('结构') }} · {{ children.length }}</summary>
    <dl class="metadata-value-children">
      <div v-for="[key, child] in children" :key="key" class="metadata-value-child">
        <dt class="metadata-value-key">{{ key }}</dt>
        <dd class="metadata-value-content"><MetadataValueView :value="child" /></dd>
      </div>
    </dl>
  </details>
  <pre v-else class="metadata-value-text">{{ value === null ? 'null' : String(value) }}</pre>
</template>
<style scoped>
.metadata-value-tree {
  min-width: 0;
}
.metadata-value-children {
  margin: 8px 0 0 12px;
}
.metadata-value-child {
  padding: 5px 0 5px 12px;
  border-left: 1px solid var(--border);
}
.metadata-value-key {
  color: var(--muted);
  overflow-wrap: anywhere;
}
.metadata-value-content {
  margin: 4px 0 0;
}
.metadata-value-text {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: inherit;
}
</style>
