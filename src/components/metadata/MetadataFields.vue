<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import { tr } from '../../i18n';
import type { MetadataEntry, MetadataValue } from '../../services/contracts';
import MetadataValueView from './MetadataValueView.vue';

const props = defineProps<{ entries: MetadataEntry[]; query: string; group: string }>();
const emit = defineEmits<{ copy: [value: MetadataValue] }>();
const page = shallowRef(1);
const category = (entry: MetadataEntry) =>
  ['EXIF', 'IPTC', 'XMP', 'MakerNotes'].includes(entry.group) ? entry.group : 'other';
const filtered = computed(() => {
  const query = props.query.trim().toLocaleLowerCase();
  return props.entries.filter(
    (entry) =>
      (!props.group || category(entry) === props.group) &&
      (!query || JSON.stringify(entry).toLocaleLowerCase().includes(query)),
  );
});
const pageCount = computed(() => Math.max(1, Math.ceil(filtered.value.length / 100)));
const visible = computed(() => filtered.value.slice((page.value - 1) * 100, page.value * 100));
watch(
  () => [props.entries, props.query, props.group],
  () => {
    page.value = 1;
  },
);
function preview(value: MetadataValue) {
  if (value !== null && typeof value === 'object') return tr('展开查看结构化值');
  const text = value === null ? 'null' : String(value);
  return text.length > 160 ? text.slice(0, 160) + '…' : text;
}
</script>
<template>
  <div class="metadata-fields">
    <p class="muted small" role="status">
      {{ tr('匹配 {0} / {1} 个字段', { 0: filtered.length, 1: entries.length }) }}
    </p>
    <p v-if="!filtered.length" class="notice">{{ tr('没有匹配的字段') }}</p>
    <details v-for="entry in visible" :key="entry.key" class="metadata-field">
      <summary class="metadata-field-summary">
        <span class="metadata-field-label">{{ entry.label || entry.tag }}</span>
        <span class="metadata-field-group">{{ entry.group }}</span>
        <span class="metadata-field-preview">{{ preview(entry.displayValue) }}</span>
      </summary>
      <div class="metadata-field-detail">
        <dl class="metadata-field-attributes">
          <dt>{{ tr('原始标签') }}</dt>
          <dd>{{ entry.key }}</dd>
          <dt>{{ tr('标签标识') }}</dt>
          <dd><MetadataValueView :value="entry.tagId" /></dd>
          <dt>{{ tr('数据类型') }}</dt>
          <dd>{{ entry.dataType ?? tr('解析器未提供') }}</dd>
          <dt>{{ tr('可读值') }}</dt>
          <dd><MetadataValueView :value="entry.displayValue" /></dd>
          <dt>{{ tr('机器值') }}</dt>
          <dd><MetadataValueView :value="entry.value" /></dd>
          <template v-if="entry.rawValue !== null">
            <dt>{{ tr('原始表示') }}</dt>
            <dd><MetadataValueView :value="entry.rawValue" /></dd>
          </template>
        </dl>
        <button class="text-btn" @click="emit('copy', entry.value)">{{ tr('复制值') }}</button>
      </div>
    </details>
    <nav v-if="pageCount > 1" class="metadata-pagination" :aria-label="tr('元数据分页')">
      <button class="btn" :disabled="page === 1" @click="page--">{{ tr('上一页') }}</button>
      <span>{{ page }} / {{ pageCount }}</span>
      <button class="btn" :disabled="page === pageCount" @click="page++">{{ tr('下一页') }}</button>
    </nav>
  </div>
</template>
<style scoped>
.metadata-fields {
  min-width: 0;
}
.metadata-field {
  border-top: 1px solid var(--border);
}
.metadata-field-summary {
  display: grid;
  grid-template-columns: minmax(140px, 1fr) 80px minmax(140px, 2fr);
  gap: 12px;
  padding: 12px 4px;
  cursor: pointer;
}
.metadata-field-label {
  font-weight: 600;
  overflow-wrap: anywhere;
}
.metadata-field-group {
  color: var(--muted);
  font-size: 12px;
}
.metadata-field-preview {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.metadata-field-detail {
  padding: 4px 12px 16px;
}
.metadata-field-attributes {
  display: grid;
  grid-template-columns: 100px minmax(0, 1fr);
  gap: 12px;
}
.metadata-field-attributes dt {
  color: var(--muted);
}
.metadata-field-attributes dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.metadata-pagination {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 20px;
  padding: 16px;
}
@media (max-width: 640px) {
  .metadata-field-summary {
    grid-template-columns: minmax(0, 1fr) 80px;
  }
  .metadata-field-preview {
    grid-column: 1 / -1;
  }
  .metadata-field-attributes {
    grid-template-columns: 80px minmax(0, 1fr);
  }
}
</style>
