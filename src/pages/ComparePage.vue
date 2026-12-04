<script setup lang="ts">
import { tr } from '../i18n';
import { files } from '../services/format';
import { useCompare } from '../composables/compare';
import Icon from '../components/Icon.vue';
import EmptyState from '../components/EmptyState.vue';
import MediaStage from '../components/MediaStage.vue';
import ReviewControls from '../components/ReviewControls.vue';
const c = useCompare();
const { lib, panes, active, activeAsset, busy, checking, navigating, issue, issueDetail, sync, currentView } =
  c;
</script>
<template>
  <div class="compare-page viewer-page">
    <header class="viewer-top">
      <button class="btn ghost" :disabled="navigating" @click="c.close">
        <Icon name="back" :size="17" />{{ tr('返回原处') }}
      </button>
      <div class="viewer-title">
        <strong>{{ tr('多图对比') }} · {{ panes.length }}</strong>
        <span class="compare-current" :title="activeAsset?.filename">
          {{
            tr('当前操作：{0}', { 0: activeAsset?.filename ?? tr(panes.length ? '尚未就绪' : '未选择照片') })
          }}
        </span>
      </div>
      <div class="compare-tools">
        <button class="btn ghost" :disabled="!panes.length || !lib.history.length || busy" @click="c.undo">
          <Icon name="undo" :size="15" />{{ tr('撤销') }}
        </button>
        <label class="check-label">
          <input v-model="sync" type="checkbox" />
          <span
            >{{ tr('同步缩放 / 平移') }}<small>{{ sync ? tr('全部对比图') : tr('各图独立') }}</small></span
          >
        </label>
        <button class="btn ghost" :disabled="!activeAsset" @click="c.togglePixels">
          {{ currentView.actualPixels ? tr('1:1 原图') : tr('适应窗口') }}
        </button>
      </div>
    </header>
    <div v-if="issue" class="compare-notice" role="alert">
      <span>{{ tr(issue) }} {{ tr(issueDetail) }}</span>
      <button class="btn" :disabled="busy || checking" @click="c.check">{{ tr('核对照片状态') }}</button>
      <button class="btn" @click="c.leaveAnyway">{{ tr('离开后核对') }}</button>
    </div>
    <div
      v-if="panes.length"
      class="compare-grid"
      :style="{ gridTemplateColumns: `repeat(${panes.length <= 2 ? panes.length : 2}, minmax(0,1fr))` }"
    >
      <article
        v-for="(pane, index) in panes"
        :key="pane.id"
        class="compare-item"
        :class="{ active: active === pane.id }"
        tabindex="0"
        :aria-label="
          tr('对比照片 {0}：{1}', {
            0: index + 1,
            1: pane.asset?.filename ?? tr(pane.state === 'loading' ? '正在读取…' : '尚未就绪'),
          })
        "
        @pointerdown.capture="c.activate(pane.id)"
        @click="c.activate(pane.id)"
        @focusin="c.activate(pane.id)"
      >
        <div class="compare-item-heading">
          <div class="compare-caption">
            <span class="compare-active-label"
              ><Icon v-if="active === pane.id" name="check" :size="13" />
              {{ active === pane.id ? tr('当前操作') : tr('照片 {0}', { 0: index + 1 }) }}</span
            >
            <strong :title="pane.asset?.filename">{{
              pane.asset?.filename ?? tr(pane.state === 'loading' ? '正在读取…' : '尚未就绪')
            }}</strong>
            <span v-if="pane.asset" class="compare-summary">
              {{ pane.asset.extension.toUpperCase() }}
              <template v-if="pane.asset.width && pane.asset.height">
                · {{ pane.asset.width }} × {{ pane.asset.height }}</template
              >
              <template v-if="pane.asset.fileState !== 'available'">
                · {{ files[pane.asset.fileState] }}</template
              >
            </span>
          </div>
          <button
            v-if="pane.asset"
            class="text-btn"
            :disabled="busy || !c.canMark(pane.id)"
            @click.stop="c.mark(pane.id, { pickState: 'keep' })"
          >
            <Icon name="flag" :size="14" />{{ tr('保留这一张') }}
          </button>
        </div>
        <div v-if="pane.state === 'loading'" class="stage-fallback" role="status">
          {{ tr('正在读取照片…') }}
        </div>
        <MediaStage
          v-else-if="pane.asset"
          :asset="pane.asset"
          :zoom="c.view(pane.id).zoom"
          :actual-pixels="c.view(pane.id).actualPixels"
          :sync-pan="c.view(pane.id).pan"
          @pan="c.setView(pane.id, { pan: $event })"
          @zoom="c.setView(pane.id, { zoom: $event })"
        />
        <div v-if="pane.error" class="compare-pane-error" role="alert">
          <strong v-if="pane.state === 'refresh-error'">{{ tr('已保存，当前显示尚未核实') }}</strong>
          <strong v-else-if="pane.state === 'uncertain'">{{ tr('提交结果未确认') }}</strong>
          <span>{{ tr(pane.error) }}</span>
          <span v-if="pane.reading" role="status">{{ tr('正在读取照片…') }}</span>
          <button
            class="text-btn"
            :disabled="busy || pane.reading"
            @click="c.read(pane.id, pane.state === 'refresh-error')"
          >
            {{ pane.state === 'read-error' ? tr('重新读取照片') : tr('核对照片状态') }}
          </button>
        </div>
        <ReviewControls
          v-if="pane.asset"
          :review="pane.asset.review"
          compact
          :busy="busy || !c.canMark(pane.id)"
          @patch="c.mark(pane.id, $event)"
        />
      </article>
    </div>
    <EmptyState
      v-else
      icon="layers"
      :title="tr('先选出想要对比的照片')"
      :description="tr('此对比入口不存在或已失效。请从图库、筛选结果或旅行相册重新选择 2–4 张照片。')"
      :action="tr('回到图库')"
      @action="c.close"
    />
    <footer class="viewer-footer">
      <Icon name="shield" :size="13" />{{ tr('只标记你指定的照片，每张照片的状态独立保存。') }}
    </footer>
  </div>
</template>
<style scoped>
.compare-page .viewer-top {
  min-height: 72px;
  height: auto;
  padding: 10px 16px;
  gap: 12px;
}
.compare-page .viewer-title {
  display: block;
  flex: 1;
  min-width: 0;
  text-align: left;
}
.compare-page .viewer-title strong {
  font-size: 14px;
}
.compare-page .viewer-title > span {
  font-size: 12px;
  color: var(--text-secondary);
  margin-top: 3px;
}
.compare-current {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.compare-tools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}
.compare-tools small {
  display: block;
  font-size: 11px;
  color: var(--muted);
}
.compare-page .compare-grid {
  gap: 10px;
  padding: 12px;
  grid-auto-rows: minmax(270px, 1fr);
  overflow: auto;
}
.compare-page .compare-item {
  border-color: var(--line);
  border-radius: var(--r-xs);
  box-shadow: none;
  overflow: auto;
}
.compare-page .compare-item.active {
  border-color: var(--accent-ink);
}
.compare-page .compare-item:focus-visible {
  outline: 3px solid var(--text);
  outline-offset: 2px;
}
.compare-page button:focus-visible,
.compare-page input:focus-visible {
  outline-color: var(--text);
}
.compare-page .compare-item-heading {
  padding: 8px 10px;
  gap: 8px;
  align-items: flex-start;
}
.compare-caption {
  min-width: 0;
}
.compare-caption strong {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}
.compare-active-label {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 18px;
  font-size: 11px;
  color: var(--muted);
}
.active .compare-active-label {
  color: var(--accent-ink);
}
.compare-summary {
  display: block;
  font-size: 11px;
  color: var(--muted);
  margin-top: 2px;
}
.compare-page .compare-item-heading .text-btn {
  font-size: 12px;
  flex-shrink: 0;
}
.compare-page :deep(button),
.compare-page .check-label {
  min-width: 24px;
  min-height: 28px;
}
.compare-page :deep(.review-btn) {
  font-size: 12px;
  min-height: 28px;
}
.compare-page :deep(.review-controls) {
  padding: 7px 10px;
}
.compare-page :deep(.star-btn) {
  color: var(--muted);
}
.compare-page :deep(.star-btn.filled) {
  color: var(--accent-ink);
}
.compare-page :deep(.star-btn.filled .icon) {
  fill: currentColor;
}
.compare-page :deep(.text-btn),
.compare-page :deep(.icon-btn:hover) {
  color: var(--accent-ink);
}
.compare-page :deep(.review-btn:not(.active):hover) {
  color: var(--text-secondary);
}
.compare-page :deep(.review-btn.reject.active) {
  color: var(--text);
}
.compare-pane-error,
.compare-notice {
  padding: 8px 12px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  color: var(--text);
  background: var(--warning-bg);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.compare-pane-error strong {
  flex-basis: 100%;
}
.compare-page .viewer-footer {
  font-size: 12px;
  height: auto;
  min-height: 32px;
  padding: 8px 16px;
}
@media (max-width: 1000px) {
  .compare-page .viewer-top {
    flex-wrap: wrap;
  }
  .compare-tools {
    flex-basis: 100%;
    justify-content: flex-end;
  }
}
@media (max-width: 600px) {
  .compare-page .compare-grid {
    grid-template-columns: minmax(0, 1fr) !important;
    grid-auto-rows: minmax(340px, 1fr);
    overflow: auto;
  }
  .compare-tools {
    justify-content: flex-start;
    gap: 8px;
  }
}
</style>
