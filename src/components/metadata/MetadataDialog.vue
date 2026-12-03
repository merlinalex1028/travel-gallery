<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import { ElDialog } from 'element-plus';
import { locale, tr } from '../../i18n';
import type { MetadataValue } from '../../services/contracts';
import { usePhotoMetadata } from './usePhotoMetadata';
import MetadataFields from './MetadataFields.vue';

const props = defineProps<{ asset: { id: string; filename: string } | null }>();
const emit = defineEmits<{ close: [] }>();
const { data, loading, error, refresh } = usePhotoMetadata(() => props.asset?.id);
const sourceIndex = shallowRef(0);
const query = shallowRef('');
const group = shallowRef('');
const copyStatus = shallowRef('');
const selected = computed(() => data.value?.documents[sourceIndex.value]);
const readAt = computed(() => (data.value ? new Date(data.value.readAt).toLocaleString(locale.value) : ''));
watch(
  () => data.value,
  () => {
    sourceIndex.value = 0;
  },
);
watch(
  () => props.asset?.id,
  () => {
    query.value = '';
    group.value = '';
    copyStatus.value = '';
  },
);
async function copy(value: MetadataValue) {
  try {
    await navigator.clipboard.writeText(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
    copyStatus.value = tr('已复制');
  } catch {
    copyStatus.value = tr('无法复制，请检查剪贴板权限');
  }
}
function copySource() {
  const document = selected.value;
  if (document) void copy(JSON.stringify(document, null, 2));
}
const status = computed(() => {
  switch (selected.value?.status) {
    case 'partial':
      return tr('部分读取：以下问题可能影响字段完整性');
    case 'unreadable':
      return tr('无法读取此来源');
    case 'empty':
      return tr('此来源没有可读取的元数据');
    default:
      return '';
  }
});
</script>
<template>
  <ElDialog
    :model-value="!!asset"
    :title="tr('完整元数据')"
    width="min(1000px, calc(100vw - 32px))"
    top="5vh"
    append-to-body
    destroy-on-close
    @update:model-value="
      (open: boolean) => {
        if (!open) emit('close');
      }
    "
  >
    <div class="metadata-dialog-content">
      <p class="metadata-filename">{{ asset?.filename }}</p>
      <p class="muted small">{{ tr('只读查看来源信息；不会修改原片、附属文件或旅图整理记录。') }}</p>
      <p v-if="loading" class="notice" role="status">{{ tr('正在读取完整元数据…') }}</p>
      <p v-if="error" class="notice warning" role="alert">{{ error }}</p>
      <template v-if="data">
        <p class="notice" :class="{ warning: data.stale }">
          {{
            data.stale
              ? tr('来源不可访问，显示上次读取内容')
              : data.fromCache
                ? tr('已核对来源，显示缓存内容')
                : tr('已读取来源')
          }}
          · {{ readAt }}
        </p>
        <div class="metadata-toolbar">
          <label class="metadata-source">
            <span>{{ tr('信息来源') }}</span>
            <select v-model="sourceIndex" :aria-label="tr('信息来源')">
              <option v-for="(document, index) in data.documents" :key="document.relativePath" :value="index">
                {{ document.kind === 'embedded' ? tr('照片内嵌信息') : document.relativePath }}
                {{ document.shared ? ` · ${tr('共享附属文件')}` : '' }}
                · {{ document.entries.length }}
              </option>
            </select>
          </label>
          <label class="metadata-group">
            <span>{{ tr('字段分组') }}</span>
            <select v-model="group" :aria-label="tr('字段分组')">
              <option value="">{{ tr('全部分组') }}</option>
              <option>EXIF</option>
              <option>IPTC</option>
              <option>XMP</option>
              <option>MakerNotes</option>
              <option value="other">{{ tr('其他信息') }}</option>
            </select>
          </label>
          <label class="metadata-search">
            <span>{{ tr('搜索元数据') }}</span>
            <input
              v-model="query"
              type="search"
              :placeholder="tr('搜索字段名、说明或完整值')"
              :aria-label="tr('搜索元数据')"
            />
          </label>
        </div>
        <template v-if="selected">
          <p v-if="status" class="notice" :class="{ warning: selected.status !== 'empty' }" role="status">
            {{ status }}
          </p>
          <ul v-if="selected.issues.length" class="metadata-issues">
            <li v-for="(issue, index) in selected.issues" :key="index">{{ tr(issue) }}</li>
          </ul>
          <MetadataFields :entries="selected.entries" :query="query" :group="group" @copy="copy" />
        </template>
      </template>
    </div>
    <template #footer>
      <div class="metadata-footer">
        <span class="small muted" role="status">{{ copyStatus }}</span>
        <button class="btn" :disabled="loading || !selected" @click="copySource">
          {{ tr('复制当前来源全部字段') }}
        </button>
        <button class="btn" :disabled="loading" @click="refresh">{{ tr('刷新') }}</button>
        <button class="btn primary" @click="emit('close')">{{ tr('关闭') }}</button>
      </div>
    </template>
  </ElDialog>
</template>
<style scoped>
.metadata-dialog-content {
  max-height: 65vh;
  overflow: auto;
  color: var(--text);
  padding-right: 4px;
}
.metadata-filename {
  font-weight: 600;
  overflow-wrap: anywhere;
  margin-top: 0;
}
.metadata-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin: 16px 0;
}
.metadata-source {
  flex: 2 1 260px;
  min-width: 0;
}
.metadata-group {
  flex: 1 1 130px;
}
.metadata-search {
  flex: 2 1 240px;
  min-width: 0;
}
.metadata-toolbar label {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.metadata-toolbar select,
.metadata-toolbar input {
  width: 100%;
  min-width: 0;
  color: var(--text);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px 10px;
  font: inherit;
}
.metadata-issues {
  color: var(--muted);
  overflow-wrap: anywhere;
}
.metadata-footer {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  justify-content: flex-end;
  align-items: center;
}
.metadata-footer > span {
  margin-right: auto;
}
</style>
