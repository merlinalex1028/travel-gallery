import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import { defineComponent, onMounted, watch } from 'vue';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { setLocale } from '../i18n';
import ViewerPage from '../pages/ViewerPage.vue';
import LibraryPage from '../pages/LibraryPage.vue';
import { useApp } from '../stores/app';
import { useLibrary } from '../stores/library';
import { useCompareNavigation } from '../composables/compareNavigation';
import type { AssetDetail, AssetFilter } from '../services/contracts';
import golden from '../../tests/fixtures/contracts.json';
const restored = vi.fn().mockResolvedValue(true);
const invoke = vi.hoisted(() => vi.fn());
vi.mock('../services/api', () => ({ api: invoke, errorMessage: (e: Error) => e.message }));
vi.mock('element-plus', () => ({
  ElMessage: { info: vi.fn(), error: vi.fn(), success: vi.fn() },
  ElMessageBox: { prompt: vi.fn() },
}));
let wrapper: VueWrapper | undefined;
let owner: ReturnType<typeof useCompareNavigation>;
let records: AssetDetail[];
let storm = false;
const matches = (a: AssetDetail, f: AssetFilter) =>
  (!f.captureLocalFrom || a.captureLocal!.slice(0, 10) >= f.captureLocalFrom) &&
  (!f.captureLocalTo || a.captureLocal!.slice(0, 10) <= f.captureLocalTo) &&
  (f.captureDateKnown !== false || !a.captureLocal) &&
  (!f.gpsCell || (a.gpsLat === f.gpsCell[0] && a.gpsLon === f.gpsCell[1]));
beforeEach(() => {
  setActivePinia(createPinia());
  setLocale('zh-CN');
  storm = false;
  restored.mockClear();
  records = [
    { id: 'iphone', filename: 'iPhone.jpg', captureLocal: '2026-06-15T23:30:00', gpsLat: 35, gpsLon: 139 },
    { id: 'raw', filename: 'Canon.cr3', captureLocal: '2026-06-16T09:00:00', gpsLat: null, gpsLon: null },
    { id: 'other', filename: 'Other.jpg', captureLocal: '2026-06-16T10:00:00', gpsLat: 36, gpsLon: 140 },
  ].map((a) => ({ ...structuredClone(golden.assetDetail), ...a }) as AssetDetail);
  records[0]!.captureTzMin = -600; // Local June 15 crosses into June 16 UTC.
  records[0]!.captureUtcMs = Date.UTC(2026, 5, 16, 9, 30);
  records[1]!.extension = 'cr3';
  records[1]!.cameraModel = 'Canon synthetic RAW';
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, request: any) => {
    const filter = request?.filter ?? {};
    const items = records.filter((a) => matches(a, filter));
    if (command === 'list_trips') return [{ id: 'trip', name: 'Synthetic trip' }];
    if (command === 'get_asset') {
      const asset = records.find((a) => a.id === request.assetId);
      if (!asset) throw new Error('record not found');
      return structuredClone(asset);
    }
    if (command === 'get_asset_neighbors')
      return { previousId: null, nextId: null, items: [], total: records.length, position: 1 };
    if (command === 'resolve_preview') return { ready: false };
    if (command === 'query_assets') {
      const start = Number(request.cursor ?? 0);
      return {
        items: items.slice(start, start + 120),
        total: items.length,
        nextCursor: start + 120 < items.length ? String(start + 120) : null,
        queryFingerprint: JSON.stringify(filter),
        catalogEpoch: 0,
      };
    }
    if (command === 'timeline_stats')
      return ['2026-06-15', '2026-06-16'].map((date) => ({
        date,
        count: items.filter((a) => a.captureLocal?.startsWith(date)).length,
        photos: 1,
        videos: 0,
        reviewed: 0,
        unknownTimezone: 0,
      }));
    if (command === 'map_assets')
      return items
        .filter((a) => a.gpsLat != null)
        .map((a) => ({ lat: a.gpsLat, lon: a.gpsLon, count: 1, assetId: a.id }));
    throw new Error(command);
  });
  useApp().settings.showInspector = false;
});
afterEach(() => {
  wrapper?.unmount();
  owner?.dispose();
});
async function setup() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      ...['/trips/:id', '/library', '/filter'].map((path) => ({ path, component: LibraryPage })),
      { path: '/viewer/:assetId', component: ViewerPage },
      { path: '/settings', component: { template: '<p>Settings</p>' } },
    ],
  });
  owner = useCompareNavigation(router);
  await router.push('/trips/trip');
  wrapper = mount(defineComponent({ components: { RouterView }, template: '<RouterView />' }), {
    global: {
      plugins: [router],
      stubs: {
        Icon: true,
        Inspector: true,
        FilterPanel: true,
        SelectionBar: true,
        OfflinePhotoMap: {
          name: 'OfflinePhotoMap',
          props: ['camera'],
          template: '<div class="map-adapter" />',
        },
        MediaStage: { template: '<div>synthetic preview</div>' },
        MediaThumbnail: true,
        ReviewControls: true,
        MediaGrid: {
          name: 'MediaGrid',
          props: ['items'],
          setup(props: any, { expose, emit }: any) {
            const flood = () => {
              if (storm) for (let i = 0; i < 3; i++) emit('loadMore');
            };
            onMounted(flood);
            watch(() => props.items, flood);
            expose({
              captureAnchor: () => ({ assetId: 'iphone', nearbyIds: ['raw', 'other'], offset: 12 }),
              restoreAnchor: (...args: any[]) => {
                flood();
                return restored(...args);
              },
            });
          },
          template:
            '<div><button v-for="a in items" :key="a.id" class="photo" @click="$emit(\'open\',a)">{{a.filename}}</button></div>',
        },
      },
    },
  });
  await flushPromises();
  return { router, lib: useLibrary() };
}
async function click(text: string) {
  await wrapper!
    .findAll('button')
    .find((b) => b.text().includes(text))!
    .trigger('click');
  await flushPromises();
}
it('links dates and original GPS cells in the existing trip list without losing no-GPS photos', async () => {
  const { lib, router } = await setup();
  expect(wrapper!.text()).toContain('日期与地点');
  await click('日期与地点');
  await click('2026-06-16');
  expect(lib.items.map((a) => a.id)).toEqual(['raw', 'other']);
  expect(lib.filter.collectionId).toBe('trip');
  await click('36.00');
  expect(lib.items.map((a) => a.id)).toEqual(['other']);
  await click('2026-06-15');
  expect(lib.items).toHaveLength(0);
  expect(wrapper!.text()).toContain('清除地点');
  await click('清除地点');
  expect(lib.items.map((a) => a.id)).toEqual(['iphone']);
  expect(router.currentRoute.value.path).toBe('/trips/trip');
});
it('keeps the trip fixed when clearing toolbar conditions', async () => {
  const { lib } = await setup();
  lib.filter.gpsCell = [35, 139];
  await flushPromises();
  await click('清空条件');
  expect(lib.filter).toEqual({ collectionId: 'trip' });
});

it('uses date statistics without date/place and map statistics without place', async () => {
  const { lib } = await setup();
  await click('日期与地点');
  await click('35.00');
  await click('2026-06-15');
  expect(lib.items.map((a) => a.id)).toEqual(['iphone']);
  const calls = invoke.mock.calls;
  const dates = calls.filter(([c]) => c === 'timeline_stats');
  expect(dates).toHaveLength(1);
  expect(dates[0]![1].filter).toEqual({ collectionId: 'trip' });
  const map = calls.filter(([c]) => c === 'map_assets').at(-1)![1].filter;
  expect(map).toEqual({
    collectionId: 'trip',
    captureDateKnown: true,
    captureLocalFrom: '2026-06-15',
    captureLocalTo: '2026-06-15',
  });
});
it('rejects late map results after a newer date event', async () => {
  await setup();
  const original = invoke.getMockImplementation()!;
  let finish!: (value: unknown) => void;
  invoke.mockImplementation((command, request) =>
    command === 'map_assets' && !request.filter.captureLocalFrom
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : original(command, request),
  );
  await click('日期与地点');
  await click('2026-06-16');
  finish([{ lat: 1, lon: 2, count: 99, assetId: 'old' }]);
  await flushPromises();
  expect(wrapper!.text()).toContain('36.00');
  expect(wrapper!.text()).not.toContain('1.00, 2.00');
});
it('keeps dates and photos usable when map positions fail and allows retry', async () => {
  const { lib } = await setup();
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, request) =>
    command === 'map_assets' ? Promise.reject(new Error('offline query')) : original(command, request),
  );
  await click('日期与地点');
  expect(wrapper!.text()).toContain('日期和照片列表仍可使用');
  await click('2026-06-16');
  expect(lib.items.map((a) => a.id)).toEqual(['raw', 'other']);
  invoke.mockImplementation(original);
  await click('重试');
  expect(wrapper!.text()).toContain('36.00');
});
it.each(['button', 'escape', 'back'])(
  'restores the trip query, selection and stable anchor through viewer %s',
  async (mode) => {
    const { lib, router } = await setup();
    await click('日期与地点');
    await click('2026-06-15');
    await click('35.00');
    lib.selected = new Set(['iphone']);
    const before = invoke.mock.calls.filter(([c]) => c === 'query_assets').length;
    await wrapper!.get('.photo').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/viewer/iphone');
    if (mode === 'back') router.back();
    else if (mode === 'escape')
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    else await click('返回图库');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/trips/trip');
    expect(lib.filter.gpsCell).toEqual([35, 139]);
    expect(lib.filter.captureLocalFrom).toBe('2026-06-15');
    expect([...lib.selected]).toEqual(['iphone']);
    expect(restored).toHaveBeenCalledWith('iphone', 12, expect.any(Function), 'iphone');
    expect(invoke.mock.calls.filter(([c]) => c === 'query_assets')).toHaveLength(before);
    expect(wrapper!.find('#trip-browse-panel').exists()).toBe(true);
  },
);
it('returns only confirmed loaded IDs within the 480-item budget after catalog changes', async () => {
  const { lib, router } = await setup();
  const sample = records[0]!;
  records = Array.from({ length: 600 }, (_, i) => ({
    ...sample,
    id: `photo-${i}`,
    filename: `Synthetic-${i}.jpg`,
  }));
  await lib.search();
  for (let i = 0; i < 4; i++) await lib.search(true);
  lib.selected = new Set(['photo-0', 'photo-550']);
  await wrapper!.get('.photo').trigger('click');
  await flushPromises();
  owner.dirty();
  const before = invoke.mock.calls.filter(([c]) => c === 'query_assets').length;
  router.back();
  await flushPromises();
  expect(invoke.mock.calls.filter(([c]) => c === 'query_assets').length - before).toBe(4);
  expect(lib.items).toHaveLength(480);
  expect([...lib.selected]).toEqual(['photo-0']);
});
it('shows missing source records as indexed photos and never calls them deleted', async () => {
  const { lib } = await setup();
  records[0]!.fileState = 'missing';
  await lib.search();
  await click('日期与地点');
  await click('2026-06-15');
  expect(lib.items[0]!.id).toBe('iphone');
  expect(wrapper!.text()).not.toContain('已删除');
});
it('renders the panel in English and keeps native button keyboard semantics', async () => {
  await setup();
  setLocale('en-US');
  await flushPromises();
  expect(wrapper!.text()).toContain('Dates and places');
  await click('Dates and places');
  expect(wrapper!.find('button[aria-expanded="true"]').exists()).toBe(true);
  expect(wrapper!.findAll('button[aria-pressed]').length).toBeGreaterThan(2);
});
it('handles unknown capture days without converting the computer timezone', async () => {
  const { lib } = await setup();
  records.push({ ...records[1]!, id: 'unknown', captureLocal: null, captureTimeSource: 'mtime' });
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, request) =>
    command === 'timeline_stats'
      ? Promise.resolve([{ date: null, count: 1, photos: 1, videos: 0, reviewed: 0, unknownTimezone: 1 }])
      : original(command, request),
  );
  await click('日期与地点');
  await click('未知日期');
  expect(lib.filter).toEqual({ collectionId: 'trip', captureDateKnown: false });
  expect(lib.items.map((a) => a.id)).toEqual(['unknown']);
  expect(wrapper!.text()).toContain('时区未知');
});
it('isolates a failed date aggregate from the map and result list', async () => {
  const { lib } = await setup();
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, request) =>
    command === 'timeline_stats' ? Promise.reject(new Error('date read failed')) : original(command, request),
  );
  await click('日期与地点');
  expect(wrapper!.text()).toContain('暂时无法读取拍摄日期');
  await click('35.00');
  expect(lib.items.map((a) => a.id)).toEqual(['iphone']);
});
it('suppresses a slow photo query after the user switches dates again', async () => {
  const { lib } = await setup();
  await click('日期与地点');
  const original = invoke.getMockImplementation()!;
  let finish!: (value: unknown) => void;
  invoke.mockImplementation((command, request) =>
    command === 'query_assets' && request.filter.captureLocalFrom === '2026-06-15'
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : original(command, request),
  );
  await click('2026-06-15');
  await click('2026-06-16');
  finish({ items: [records[0]], total: 1, nextCursor: null, queryFingerprint: 'old', catalogEpoch: 0 });
  await flushPromises();
  expect(lib.items.map((a) => a.id)).toEqual(['raw', 'other']);
});
it('keeps the viewer return intent intact when a navigation guard cancels it', async () => {
  const { router, lib } = await setup();
  await click('日期与地点');
  await click('2026-06-15');
  lib.selected = new Set(['iphone']);
  await wrapper!.get('.photo').trigger('click');
  await flushPromises();
  const remove = router.beforeResolve((to) => (to.path.startsWith('/trips/') ? false : undefined));
  router.back();
  await flushPromises();
  expect(router.currentRoute.value.path).toBe('/viewer/iphone');
  expect(lib.filter.captureLocalFrom).toBe('2026-06-15');
  remove();
  await click('返回图库');
  expect(router.currentRoute.value.path).toBe('/trips/trip');
  expect([...lib.selected]).toEqual(['iphone']);
});
it('supports valid Back/Forward and invalidates an old viewer after a new query', async () => {
  const { router, lib } = await setup();
  await click('日期与地点');
  await click('2026-06-15');
  await wrapper!.get('.photo').trigger('click');
  await flushPromises();
  router.back();
  await flushPromises();
  router.forward();
  await flushPromises();
  expect(router.currentRoute.value.path).toBe('/viewer/iphone');
  expect(owner.viewerContext()).toBe(true);
  router.back();
  await flushPromises();
  await click('2026-06-16');
  router.forward();
  await flushPromises();
  expect(owner.viewerContext()).toBe(false);
  await click('返回图库');
  expect(router.currentRoute.value.path).toBe('/library');
  expect(lib.filter).toEqual({});
});
it('returns safely when the original trip is confirmed removed, without visiting its route', async () => {
  const { router } = await setup();
  await wrapper!.get('.photo').trigger('click');
  await flushPromises();
  useApp().trips = [];
  useApp().tripsState = 'ready';
  const destinations: string[] = [];
  const remove = router.afterEach((to) => {
    destinations.push(to.path);
  });
  await click('返回图库');
  remove();
  expect(router.currentRoute.value.path).toBe('/library');
  expect(destinations).toEqual(['/library']);
});
it('does not classify a failed trip read as a removed trip', async () => {
  const { router } = await setup();
  await wrapper!.get('.photo').trigger('click');
  await flushPromises();
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, request) =>
    command === 'list_trips' ? Promise.reject(new Error('catalog unavailable')) : original(command, request),
  );
  useApp().tripsState = 'error';
  useApp().trips = [];
  await click('返回图库');
  expect(router.currentRoute.value.path).toBe('/trips/trip');
  expect(wrapper!.text()).toContain('暂时无法读取旅行相册');
});
it('does not select a substitute for an asset no longer matching after return', async () => {
  const { lib, router } = await setup();
  lib.selected = new Set(['iphone']);
  await wrapper!.get('.photo').trigger('click');
  await flushPromises();
  records = records.filter((a) => a.id !== 'iphone');
  owner.dirty();
  router.back();
  await flushPromises();
  expect(lib.selected.size).toBe(0);
  expect(lib.focusId).toBe('');
  expect(restored).toHaveBeenCalledWith('raw', 0, expect.any(Function), '');
  expect(wrapper!.text()).not.toContain('已删除');
});

it('blocks virtual measurement load-more storms throughout viewer restoration', async () => {
  const { lib, router } = await setup();
  records = Array.from({ length: 600 }, (_, i) => ({
    ...records[0]!,
    id: `asset-${i}`,
    filename: `Synthetic-${i}.jpg`,
  }));
  await lib.search();
  await lib.search(true);
  await lib.search(true);
  await wrapper!.get('.photo').trigger('click');
  await flushPromises();
  storm = true;
  owner.dirty();
  const before = invoke.mock.calls.filter(([c]) => c === 'query_assets').length;
  router.back();
  await flushPromises();
  expect(invoke.mock.calls.filter(([c]) => c === 'query_assets').length - before).toBe(4);
  expect(lib.items).toHaveLength(480);
  storm = false;
  wrapper!.findComponent({ name: 'MediaGrid' }).vm.$emit('loadMore');
  await flushPromises();
  expect(lib.items).toHaveLength(600);
});
it('restores camera center, zoom, bearing and pitch after the ordinary viewer', async () => {
  const { router } = await setup();
  await click('日期与地点');
  const camera = { center: [120, 30], zoom: 5, bearing: 8, pitch: 10 };
  wrapper!.findComponent({ name: 'OfflinePhotoMap' }).vm.$emit('camera', camera);
  await wrapper!.get('.photo').trigger('click');
  await flushPromises();
  router.back();
  await flushPromises();
  expect(wrapper!.findComponent({ name: 'OfflinePhotoMap' }).props('camera')).toEqual(camera);
});
