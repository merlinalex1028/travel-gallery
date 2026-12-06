<script setup lang="ts">
import { locale, tr } from '../i18n';

import CustomSelect from '../components/CustomSelect.vue';
import { computed, onMounted, onUnmounted, shallowRef } from 'vue';
import { useRouter } from 'vue-router';
import { useApp } from '../stores/app';
import { useLibrary } from '../stores/library';
import { api } from '../services/api';
import type { Commands, MapPoint } from '../services/contracts';
import OfflinePhotoMap from '../components/OfflinePhotoMap.vue';
import Icon from '../components/Icon.vue';
import EmptyState from '../components/EmptyState.vue';
const app = useApp(),
  lib = useLibrary(),
  router = useRouter(),
  points = shallowRef<MapPoint[]>([]),
  error = shallowRef(''),
  loading = shallowRef(true);
const tripId = shallowRef(''),
  showTrails = shallowRef(false),
  trails = shallowRef<Commands['map_trails']['result']>({
    type: 'FeatureCollection',
    features: [],
    totalPhotos: 0,
    includedPhotos: 0,
    truncated: false,
    unknownTimezone: 0,
    skippedInvalidTimes: 0,
  });
const locationPage = shallowRef(1),
  locationPages = computed(() => Math.max(1, Math.ceil(points.value.length / 100))),
  visibleLocations = computed(() =>
    points.value.slice((locationPage.value - 1) * 100, locationPage.value * 100),
  );
let destroyed = false,
  generation = 0;
const fitRevision = shallowRef(0);
function open(point: MapPoint) {
  lib.setFilter({ gpsCell: [point.lat, point.lon], ...(tripId.value ? { collectionId: tripId.value } : {}) });
  void router.push('/filter?showResults=1');
}
async function reload() {
  const seq = ++generation;
  loading.value = true;
  try {
    const filter = tripId.value ? { collectionId: tripId.value } : {};
    const [locations, lines] = await Promise.all([
      api('map_assets', { filter }),
      api('map_trails', { filter }),
    ]);
    if (destroyed || seq !== generation) return;
    points.value = locations;
    trails.value = lines;
    locationPage.value = 1;
    error.value = '';
    fitRevision.value++;
  } catch {
    if (!destroyed && seq === generation) error.value = tr('无法更新地图范围，请重试。');
  } finally {
    if (!destroyed && seq === generation) loading.value = false;
  }
}
onMounted(reload);
onUnmounted(() => {
  destroyed = true;
  generation++;
});
</script>
<template>
  <section class="standard-page map-page">
    <div class="page-heading">
      <div>
        <div class="eyebrow">THE PLACES WE CARRY WITH US</div>
        <h1>{{ tr('足迹地图') }}</h1>
        <p>{{ tr('世界很大，去过的地方都在心里。') }}</p>
      </div>
      <span class="state-pill online"><Icon name="offline" :size="14" />{{ tr('完全离线') }}</span>
    </div>
    <div class="notice">
      <Icon name="info" />{{
        tr(
          '离线世界概览采用 Natural Earth 公共领域数据，供定位参考，不包含街道。只展示媒体中的真实 GPS；点击位置可查看此处全部照片，不向网络发送坐标。',
        )
      }}
    </div>
    <div class="row map-options">
      <label
        >{{ tr('旅行范围') }}
        <CustomSelect
          v-model="tripId"
          :disabled="loading"
          :aria-label="tr('地图旅行范围')"
          @change="reload"
          :options="[
            { value: '', label: tr('全部媒体') },
            ...app.trips.map((trip) => ({ value: trip.id, label: trip.name })),
          ]"
      /></label>
      <label class="check-label"
        ><input v-model="showTrails" type="checkbox" :disabled="!trails.features.length" />{{
          tr('显示按日拍摄顺序提示')
        }}</label
      >
    </div>
    <p v-if="showTrails" class="muted small">
      {{
        tr(
          '连线仅表示同日照片的拍摄顺序，不代表实际行走路线。跨日、时区变化、间隔至少6小时或跨越180°经线时断开。',
        )
      }}{{ trails.unknownTimezone ? tr('部分照片时区未知，顺序按媒体墙上时间排列。') : ''
      }}{{ trails.truncated ? tr('仅显示时间最早的5000张定位照片，请按旅行缩小范围。') : '' }}
    </p>
    <OfflinePhotoMap
      :points="points"
      :loading="loading"
      :trails="trails"
      :show-trails="showTrails"
      :fit-revision="fitRevision"
      @select="open"
    />
    <p v-if="error" class="warning-text" role="alert">{{ error }}</p>
    <div v-if="points.length" class="map-locations">
      <button v-for="point in visibleLocations" :key="`${point.lon}-${point.lat}`" @click="open(point)">
        <Icon name="locate" /><span
          ><strong>{{ point.count }} {{ tr('张照片') }}</strong
          ><small
            >{{ Math.abs(point.lat).toFixed(2) }}° {{ point.lat < 0 ? 'S' : 'N' }},
            {{ Math.abs(point.lon).toFixed(2) }}° {{ point.lon < 0 ? 'W' : 'E' }}</small
          ></span
        ><Icon name="right" :size="16" />
      </button>
    </div>
    <nav v-if="locationPages > 1" class="row" :aria-label="tr('地点列表分页')">
      <span
        >{{ points.length.toLocaleString(locale) }} {{ tr('个位置 · 第') }} {{ locationPage }} /
        {{ locationPages }} {{ tr('页') }}</span
      >
      <button class="btn" :disabled="locationPage === 1" @click="locationPage--">{{ tr('上一页') }}</button>
      <button class="btn" :disabled="locationPage === locationPages" @click="locationPage++">
        {{ tr('下一页') }}
      </button>
    </nav>
    <EmptyState
      v-if="!points.length && !error"
      :icon="loading ? 'loader' : 'map'"
      :title="loading ? tr('正在准备离线地图…') : tr('还没有带 GPS 的旅行照片')"
      :description="
        loading ? tr('正在读取本地位置和地图资源。') : tr('未记录位置的照片不会被推断出精确地点。')
      "
    />
  </section>
</template>
