<script setup lang="ts">
import { onMounted, onUnmounted, shallowRef, useTemplateRef, watch } from 'vue';
import { locale, tr } from '../i18n';
import { useApp } from '../stores/app';
import type { Commands, MapPoint } from '../services/contracts';
import type { GeoJSONSourceSpecification } from 'maplibre-gl';
import type { TripCamera } from '../composables/tripBrowse';
import { loadOfflineMapTile, offlineMapProtocol, offlineWorldSource } from '../services/offline-map';
const props = defineProps<{
  points: MapPoint[];
  loading?: boolean;
  trails?: Commands['map_trails']['result'];
  showTrails?: boolean;
  camera?: TripCamera;
  fitRevision?: number;
}>();
const emit = defineEmits<{ select: [point: MapPoint]; camera: [camera: TripCamera] }>();
const app = useApp(),
  element = useTemplateRef<HTMLElement>('map-root'),
  ready = shallowRef(false),
  mapError = shallowRef('');
const emptyTrails = { type: 'FeatureCollection' as const, features: [] };
let map: import('maplibre-gl').Map | undefined;
let destroyed = false,
  generation = 0,
  cameraGeneration = 0,
  pendingSourceRefresh = false,
  fitted = !!props.camera,
  loadTimer: ReturnType<typeof setTimeout> | undefined;
const markers = new Map<string, import('maplibre-gl').Marker>();
function mapPalette() {
  const style = getComputedStyle(document.documentElement);
  return Object.fromEntries(
    ['ocean', 'land', 'coast', 'trail'].map((name) => [name, style.getPropertyValue(`--map-${name}`).trim()]),
  );
}
function updateMapPalette() {
  if (!map || !ready.value) return;
  const colors = mapPalette();
  map.setPaintProperty('ocean', 'background-color', colors.ocean);
  map.setPaintProperty('land', 'fill-color', colors.land);
  map.setPaintProperty('coast', 'line-color', colors.coast);
  map.setPaintProperty('trails', 'line-color', colors.trail);
}
watch(() => app.isDark, updateMapPalette, { flush: 'post' });
function open(point: MapPoint) {
  emit('select', point);
}
function fitLocations(locations: MapPoint[]) {
  if (!map || !locations.length) return;
  fitted = true;
  if (locations.length === 1) {
    map.jumpTo({ center: [locations[0]!.lon, locations[0]!.lat], zoom: 6 });
    return;
  }
  let west = 180,
    east = -180,
    south = 85,
    north = -85;
  for (const point of locations) {
    west = Math.min(west, point.lon);
    east = Math.max(east, point.lon);
    const latitude = Math.max(-85, Math.min(85, point.lat));
    south = Math.min(south, latitude);
    north = Math.max(north, latitude);
  }
  map.fitBounds(
    [
      [west, south],
      [east, north],
    ],
    { padding: 60, maxZoom: 7, animate: false },
  );
}
function zoom(direction: number) {
  cameraGeneration++;
  fitted = true;
  if (direction > 0) map?.zoomIn();
  else map?.zoomOut();
}
function photoData(): Exclude<GeoJSONSourceSpecification['data'], string | undefined> {
  return {
    type: 'FeatureCollection',
    features: props.points.map((point, id) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [point.lon, point.lat] },
      properties: { ...point, id },
    })),
  };
}
async function refresh() {
  const seq = ++generation;
  for (const marker of markers.values()) marker.remove();
  markers.clear();
  if (!map || !ready.value) {
    pendingSourceRefresh = true;
    return;
  }
  const current = map;
  try {
    await Promise.all([
      (current.getSource('photos') as import('maplibre-gl').GeoJSONSource).setData(photoData(), true),
      (current.getSource('trails') as import('maplibre-gl').GeoJSONSource).setData(
        props.trails ?? emptyTrails,
        true,
      ),
    ]);
    if (destroyed || seq !== generation || current !== map) return;
    if (!fitted && !props.loading) {
      fitted = true;
      fitLocations(props.points);
    }
    current.triggerRepaint();
  } catch {
    if (!destroyed && seq === generation)
      mapError.value = tr('地图资源暂时无法加载，可通过下方坐标列表查看照片。');
  }
}
watch(
  () => [props.points, props.trails, props.loading],
  () => {
    void refresh();
  },
);
watch(
  () => props.fitRevision,
  () => {
    cameraGeneration++;
    fitLocations(props.points);
  },
);
watch(
  () => props.showTrails,
  (show) => {
    if (map?.getLayer('trails')) map.setLayoutProperty('trails', 'visibility', show ? 'visible' : 'none');
  },
);
watch(locale, () => {
  for (const marker of markers.values()) marker.remove();
  markers.clear();
  map?.triggerRepaint();
});
onMounted(async () => {
  try {
    const maplibre = await import('maplibre-gl');
    if (!element.value || destroyed) return;
    maplibre.addProtocol(offlineMapProtocol, loadOfflineMapTile);
    const colors = mapPalette();
    map = new maplibre.Map({
      container: element.value,
      attributionControl: false,
      center: [100, 30],
      zoom: 1.8,
      maxZoom: 14,
      style: {
        version: 8,
        sources: {
          world: offlineWorldSource,
          trails: { type: 'geojson', data: props.trails ?? emptyTrails },
          photos: {
            type: 'geojson',
            cluster: true,
            clusterRadius: 50,
            clusterMaxZoom: 13,
            clusterProperties: { photo_count: ['+', ['get', 'count']] },
            data: photoData(),
          },
        },
        layers: [
          { id: 'ocean', type: 'background', paint: { 'background-color': colors.ocean } },
          {
            id: 'land',
            type: 'fill',
            source: 'world',
            'source-layer': 'land',
            paint: { 'fill-color': colors.land },
          },
          {
            id: 'coast',
            type: 'line',
            source: 'world',
            'source-layer': 'land',
            paint: { 'line-color': colors.coast, 'line-width': 1 },
          },
          {
            id: 'trails',
            type: 'line',
            source: 'trails',
            layout: {
              visibility: props.showTrails ? 'visible' : 'none',
              'line-join': 'round',
              'line-cap': 'round',
            },
            paint: {
              'line-color': colors.trail,
              'line-width': 2,
              'line-opacity': 0.7,
              'line-dasharray': [2, 2],
            },
          },
          {
            id: 'photo-source',
            type: 'circle',
            source: 'photos',
            paint: { 'circle-radius': 0, 'circle-opacity': 0 },
          },
        ],
      },
    });

    loadTimer = setTimeout(() => {
      if (!ready.value && !destroyed)
        mapError.value = tr('离线地图没有完成加载，可通过下方坐标列表查看照片。');
    }, 10000);
    function updateMarkers() {
      if (!map || !ready.value) return;
      const visible = new Set<string>();
      for (const feature of map.querySourceFeatures('photos')) {
        if (feature.geometry.type !== 'Point') continue;
        const p = feature.properties;
        const key = p.cluster ? `cluster-${p.cluster_id}` : `point-${p.id}`;
        visible.add(key);
        if (markers.has(key)) continue;
        const [lon, lat] = feature.geometry.coordinates;
        if (lon === undefined || lat === undefined) continue;
        const count = Number(p.cluster ? p.photo_count : p.count);
        const button = document.createElement('button');
        button.className = 'map-marker';
        button.textContent = String(count);
        button.setAttribute(
          'aria-label',
          p.cluster
            ? tr('放大查看 {0} 张照片的位置', { 0: count })
            : tr('查看此处的 {0} 张照片', { 0: count }),
        );
        button.addEventListener('click', () => {
          if (!p.cluster) {
            // Tile geometry is quantized; use the original aggregate cell.
            open({ lon: Number(p.lon), lat: Number(p.lat), count, assetId: String(p.assetId) });
            return;
          }
          void app.perform(async () => {
            const current = map;
            const seq = generation,
              camera = ++cameraGeneration;
            const source = current?.getSource('photos') as import('maplibre-gl').GeoJSONSource | undefined;
            if (!source) return;
            const zoom = await source.getClusterExpansionZoom(Number(p.cluster_id));
            if (!destroyed && seq === generation && camera === cameraGeneration && map === current)
              current?.easeTo({ center: [lon, lat], zoom: Math.min(14, zoom + 0.3) });
          });
        });
        markers.set(key, new maplibre.Marker({ element: button }).setLngLat([lon, lat]).addTo(map));
      }
      for (const [key, marker] of markers)
        if (!visible.has(key)) {
          marker.remove();
          markers.delete(key);
        }
    }
    map.on('idle', updateMarkers);
    map.on('movestart', (event) => {
      if (event.originalEvent) {
        cameraGeneration++;
        fitted = true;
      }
    });
    function rememberCamera() {
      if (!map || destroyed) return;
      const center = map.getCenter();
      emit('camera', {
        center: [center.lng, center.lat],
        zoom: map.getZoom(),
        bearing: map.getBearing(),
        pitch: map.getPitch(),
      });
    }
    map.on('moveend', rememberCamera);
    if (props.camera) map.jumpTo(props.camera);
    else if (!props.loading) {
      fitted = true;
      fitLocations(props.points);
    }
    // Save even an empty/default viewport before a viewer can unmount this map.
    rememberCamera();
    map.on('load', () => {
      if (loadTimer) clearTimeout(loadTimer);
      mapError.value = '';
      ready.value = true;
      updateMapPalette();
      if (pendingSourceRefresh) {
        pendingSourceRefresh = false;
        void refresh();
      }
    });
    map.on('error', () => {
      mapError.value = tr('地图资源暂时无法加载，可通过下方坐标列表查看照片。');
    });
  } catch {
    mapError.value = props.points.length
      ? tr('地图暂时不可用，可通过下方地点列表查看照片。')
      : tr('暂时无法加载地图或照片位置，请重新进入此页重试。');
  }
});
onUnmounted(() => {
  destroyed = true;
  if (loadTimer) clearTimeout(loadTimer);
  generation++;
  for (const marker of markers.values()) marker.remove();
  markers.clear();
  map?.remove();
  map = undefined;
});
</script>
<template>
  <div class="offline-photo-map">
    <div ref="map-root" class="offline-map" :aria-label="tr('离线照片足迹地图')" />
    <div class="photo-map-controls" :aria-label="tr('地图缩放')">
      <button class="btn" :disabled="!ready" :aria-label="tr('地图放大')" @click="zoom(1)">+</button>
      <button class="btn" :disabled="!ready" :aria-label="tr('地图缩小')" @click="zoom(-1)">−</button>
    </div>
    <p v-if="mapError" class="warning-text" role="alert">{{ mapError }}</p>
  </div>
</template>

<style scoped>
.offline-photo-map {
  position: relative;
}
.photo-map-controls {
  position: absolute;
  right: 12px;
  top: 12px;
  display: grid;
  gap: 4px;
}
.photo-map-controls button {
  width: 32px;
  height: 32px;
  min-width: 32px;
  padding: 0;
  font-size: 20px;
}
</style>
