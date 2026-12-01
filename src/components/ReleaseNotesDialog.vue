<script setup lang="ts">
import { computed } from 'vue';
import { tr } from '../i18n';
import { renderReleaseNotes } from '../services/release-notes';

const open = defineModel<boolean>({ required: true });
const props = defineProps<{ version: string; notes: string }>();
const renderedNotes = computed(() => renderReleaseNotes(props.notes));
</script>

<template>
  <ElDialog
    v-model="open"
    :title="tr('更新说明 · v{0}', { 0: version })"
    width="min(760px, calc(100vw - 40px))"
    top="6vh"
    append-to-body
    destroy-on-close
  >
    <article class="release-notes" v-html="renderedNotes" />
    <template #footer>
      <button class="btn primary" @click="open = false">{{ tr('关闭') }}</button>
    </template>
  </ElDialog>
</template>

<style scoped>
.release-notes {
  max-height: min(65vh, calc(88vh - 190px));
  overflow-y: auto;
  overflow-wrap: anywhere;
  padding-right: 12px;
  color: var(--text);
  font-size: 14px;
  line-height: 1.8;
}
.release-notes :deep(h1),
.release-notes :deep(h2),
.release-notes :deep(h3),
.release-notes :deep(h4),
.release-notes :deep(h5),
.release-notes :deep(h6) {
  margin: 24px 0 12px;
  line-height: 1.45;
}
.release-notes :deep(h1) {
  font-size: 24px;
}
.release-notes :deep(h2) {
  font-size: 21px;
}
.release-notes :deep(h3) {
  font-size: 18px;
}
.release-notes :deep(h4),
.release-notes :deep(h5),
.release-notes :deep(h6) {
  font-size: 15px;
}
.release-notes :deep(p),
.release-notes :deep(ul),
.release-notes :deep(ol),
.release-notes :deep(blockquote),
.release-notes :deep(pre),
.release-notes :deep(table) {
  margin: 12px 0;
}
.release-notes :deep(ul),
.release-notes :deep(ol) {
  padding-left: 24px;
}
.release-notes :deep(li + li) {
  margin-top: 6px;
}
.release-notes :deep(a) {
  color: var(--accent-ink);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.release-notes :deep(code) {
  padding: 2px 5px;
  border-radius: 4px;
  background: var(--accent-soft);
  font-size: 0.9em;
}
.release-notes :deep(pre) {
  overflow-x: auto;
  padding: 12px;
  border-radius: 8px;
  background: var(--accent-soft);
  white-space: pre-wrap;
}
.release-notes :deep(pre code) {
  padding: 0;
  background: none;
}
.release-notes :deep(blockquote) {
  padding-left: 14px;
  border-left: 3px solid var(--accent);
  color: var(--muted);
}
.release-notes :deep(table) {
  width: 100%;
  border-collapse: collapse;
}
.release-notes :deep(th),
.release-notes :deep(td) {
  padding: 8px 10px;
  border: 1px solid var(--border);
  text-align: left;
}
.release-notes :deep(hr) {
  margin: 20px 0;
  border: 0;
  border-top: 1px solid var(--border);
}
.release-notes :deep(> :first-child) {
  margin-top: 0;
}
.release-notes :deep(> :last-child) {
  margin-bottom: 0;
}
</style>
