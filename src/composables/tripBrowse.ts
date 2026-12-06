import { computed, onScopeDispose, shallowRef, watch, type Ref } from 'vue';
import type { Router } from 'vue-router';
import { api, errorMessage } from '../services/api';
import type { AssetFilter, MapPoint, TimelineDay } from '../services/contracts';
import { useLibrary } from '../stores/library';

export type TripCamera = { center: [number, number]; zoom: number; bearing: number; pitch: number };
const watched = new WeakSet<Router>();
const views = new WeakMap<Router, { trip: string; camera?: TripCamera; expanded: boolean }>();
/** One event owner; watchers only request derived aggregates, never commit filters. */
export function useTripBrowse(router: Router, trip: Ref<string>) {
  const lib = useLibrary();
  if (!watched.has(router)) {
    watched.add(router);
    router.afterEach((to, _from, failure) => {
      if (failure) return;
      const saved = views.get(router);
      if (
        saved &&
        !to.path.startsWith('/viewer/') &&
        to.path !== '/compare' &&
        to.path !== `/trips/${encodeURIComponent(saved.trip)}`
      )
        views.delete(router);
    });
  }
  let view = views.get(router);
  if (!view || view.trip !== trip.value) {
    view = { trip: trip.value, expanded: false };
    views.set(router, view);
  }
  const camera = shallowRef(view.camera),
    expanded = shallowRef(view.expanded);
  const days = shallowRef<TimelineDay[]>([]),
    points = shallowRef<MapPoint[]>([]);
  const dateError = shallowRef(''),
    mapError = shallowRef('');
  const datesLoading = shallowRef(false),
    mapLoading = shallowRef(false);
  let dateGeneration = 0,
    mapGeneration = 0,
    disposed = false;

  const base = computed(() => {
    const filter: AssetFilter = JSON.parse(JSON.stringify(lib.filter));
    delete filter.captureDateKnown;
    delete filter.captureLocalFrom;
    delete filter.captureLocalTo;
    delete filter.gpsCell;
    filter.collectionId = trip.value;
    return filter;
  });
  const dateKey = computed(() => JSON.stringify(base.value));
  const mapFilter = computed(() => {
    const filter: AssetFilter = JSON.parse(JSON.stringify(lib.filter));
    delete filter.gpsCell;
    filter.collectionId = trip.value;
    return filter;
  });
  const mapKey = computed(() => JSON.stringify(mapFilter.value));
  function current(id: string, key: string, kind: 'date' | 'map', generation: number) {
    return (
      !disposed &&
      trip.value === id &&
      router.currentRoute.value.path === `/trips/${encodeURIComponent(id)}` &&
      (kind === 'date'
        ? dateGeneration === generation && dateKey.value === key
        : mapGeneration === generation && mapKey.value === key)
    );
  }
  async function loadDates() {
    const id = trip.value,
      key = dateKey.value,
      generation = ++dateGeneration;
    if (!id) return;
    datesLoading.value = true;
    dateError.value = '';
    days.value = [];
    try {
      const result = await api('timeline_stats', { filter: JSON.parse(key) });
      if (current(id, key, 'date', generation)) days.value = result;
    } catch (e) {
      if (current(id, key, 'date', generation)) dateError.value = errorMessage(e);
    } finally {
      if (current(id, key, 'date', generation)) datesLoading.value = false;
    }
  }
  async function loadMap() {
    const id = trip.value,
      key = mapKey.value,
      generation = ++mapGeneration;
    if (!id) return;
    mapLoading.value = true;
    mapError.value = '';
    points.value = [];
    try {
      const result = await api('map_assets', { filter: JSON.parse(key) });
      if (current(id, key, 'map', generation)) points.value = result;
    } catch (e) {
      if (current(id, key, 'map', generation)) mapError.value = errorMessage(e);
    } finally {
      if (current(id, key, 'map', generation)) mapLoading.value = false;
    }
  }
  watch(
    [dateKey, expanded],
    () => {
      if (expanded.value) void loadDates();
    },
    { immediate: true },
  );
  watch(
    [mapKey, expanded],
    () => {
      if (expanded.value) void loadMap();
    },
    { immediate: true },
  );
  watch(trip, (id) => {
    dateGeneration++;
    mapGeneration++;
    view = { trip: id, expanded: false };
    views.set(router, view);
    camera.value = undefined;
    expanded.value = false;
    days.value = [];
    points.value = [];
  });
  onScopeDispose(() => {
    disposed = true;
    dateGeneration++;
    mapGeneration++;
  });
  function commit(filter: AssetFilter) {
    lib.setFilter({ ...filter, collectionId: trip.value });
    void lib.search();
  }
  function chooseDate(date: string | null | undefined) {
    const filter = { ...lib.filter };
    delete filter.captureDateKnown;
    delete filter.captureLocalFrom;
    delete filter.captureLocalTo;
    if (date === null) filter.captureDateKnown = false;
    else if (date !== undefined)
      Object.assign(filter, { captureDateKnown: true, captureLocalFrom: date, captureLocalTo: date });
    commit(filter);
  }
  function choosePoint(point?: MapPoint) {
    const filter = { ...lib.filter };
    if (point) filter.gpsCell = [point.lat, point.lon];
    else delete filter.gpsCell;
    commit(filter);
  }
  return {
    days,
    points,
    dateError,
    mapError,
    datesLoading,
    mapLoading,
    camera,
    expanded,
    commit,
    chooseDate,
    choosePoint,
    loadDates,
    loadMap,
    toggle() {
      expanded.value = !expanded.value;
      view!.expanded = expanded.value;
    },
    rememberCamera(value: TripCamera) {
      camera.value = value;
      view!.camera = value;
    },
  };
}
