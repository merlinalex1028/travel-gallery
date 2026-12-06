<script setup lang="ts">
import { shallowRef } from 'vue';
import { tr } from '../i18n';
import { useLibrary } from '../stores/library';
import type { useTripBrowse } from '../composables/tripBrowse';
import OfflinePhotoMap from '../components/OfflinePhotoMap.vue';
const props = defineProps<{ browse: ReturnType<typeof useTripBrowse> }>();
const lib = useLibrary(),
  fitRevision = shallowRef(0);
function active(date: string | null | undefined) {
  if (date === null) return lib.filter.captureDateKnown === false;
  if (date === undefined)
    return (
      lib.filter.captureDateKnown === undefined && !lib.filter.captureLocalFrom && !lib.filter.captureLocalTo
    );
  return lib.filter.captureLocalFrom === date && lib.filter.captureLocalTo === date;
}
</script>
<template>
  <section class="trip-browse">
    <button
      class="btn"
      :aria-expanded="browse.expanded.value"
      aria-controls="trip-browse-panel"
      @click="browse.toggle"
    >
      {{ tr('日期与地点') }}
    </button>
    <div v-if="browse.expanded.value" id="trip-browse-panel" class="trip-browse-panel">
      <p class="muted small">
        {{ tr('按媒体当地拍摄日筛选；无 GPS 的照片仍可按日期浏览。地点条件开启时仅显示该位置的照片。') }}
      </p>
      <div class="trip-dates" :aria-label="tr('旅行拍摄日期')">
        <button class="btn" :aria-pressed="active(undefined)" @click="browse.chooseDate(undefined)">
          {{ tr('全部日期') }}
        </button>
        <button
          v-for="day in browse.days.value"
          :key="day.date ?? 'unknown'"
          class="btn"
          :aria-pressed="active(day.date)"
          @click="browse.chooseDate(day.date)"
        >
          {{ day.date ?? tr('未知日期') }} · {{ day.count }}
        </button>
      </div>
      <p v-if="browse.datesLoading.value" role="status">{{ tr('正在读取拍摄日期…') }}</p>
      <div v-if="browse.dateError.value" role="alert">
        {{ tr('暂时无法读取拍摄日期') }} · {{ browse.dateError.value }}
        <button class="text-btn" @click="browse.loadDates">{{ tr('重试') }}</button>
      </div>
      <p v-if="browse.days.value.some((day) => day.unknownTimezone)" class="muted small">
        {{ tr('部分照片时区未知，顺序按媒体墙上时间排列。') }}
      </p>
      <div class="row">
        <button class="btn" :disabled="!browse.points.value.length" @click="fitRevision++">
          {{ tr('适配照片位置') }}
        </button>
        <button v-if="lib.filter.gpsCell" class="btn" @click="browse.choosePoint()">
          {{ tr('清除地点') }}
        </button>
      </div>
      <p v-if="lib.filter.gpsCell && !lib.loading && !lib.error && !lib.items.length" role="status">
        {{ tr('此日期与地点没有交集，可清除地点继续浏览。') }}
      </p>
      <OfflinePhotoMap
        :points="browse.points.value"
        :loading="browse.mapLoading.value"
        :camera="browse.camera.value"
        :fit-revision="fitRevision"
        @select="browse.choosePoint"
        @camera="browse.rememberCamera"
      />
      <p v-if="browse.mapLoading.value" role="status">{{ tr('正在读取照片位置…') }}</p>
      <div v-if="browse.mapError.value" role="alert">
        {{ tr('暂时无法读取照片位置，日期和照片列表仍可使用。') }}
        <button class="text-btn" @click="browse.loadMap">{{ tr('重试') }}</button>
      </div>
      <p v-else-if="!browse.mapLoading.value && !browse.points.value.length" class="muted">
        {{ tr('当前日期没有带 GPS 的照片，照片列表仍可使用。') }}
      </p>
      <div class="trip-locations" :aria-label="tr('旅行照片位置')">
        <button
          v-for="point in browse.points.value"
          :key="`${point.lat},${point.lon}`"
          class="btn"
          :aria-pressed="lib.filter.gpsCell?.[0] === point.lat && lib.filter.gpsCell?.[1] === point.lon"
          @click="browse.choosePoint(point)"
        >
          {{ point.lat.toFixed(2) }}, {{ point.lon.toFixed(2) }} · {{ point.count }}
        </button>
      </div>
      <p class="muted small">
        {{ tr('离线概览中的点位是照片聚合位置，不代表真实停留点。切换日期不会自动移动地图。') }}
      </p>
    </div>
  </section>
</template>
<style scoped>
.trip-browse {
  margin: 8px 0;
  flex-shrink: 0;
}
.trip-browse-panel {
  margin-top: 8px;
  padding: 4px;
  display: grid;
  gap: 8px;
  max-height: min(280px, 28vh);
  overflow: auto;
}
.trip-dates,
.trip-locations {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  max-height: 160px;
  overflow: auto;
}
[aria-pressed='true'] {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
:deep(.offline-map) {
  height: 200px;
  min-height: 160px;
}
button {
  min-height: 32px;
}
</style>
