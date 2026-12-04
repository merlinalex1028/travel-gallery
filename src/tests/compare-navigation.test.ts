import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import { defineComponent, onMounted, watch } from 'vue';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import LibraryPage from '../pages/LibraryPage.vue';
import ComparePage from '../pages/ComparePage.vue';
import { useApp } from '../stores/app';
import { useLibrary } from '../stores/library';
import type { AssetDetail } from '../services/contracts';
import golden from '../../tests/fixtures/contracts.json';
import { useCompareNavigation } from '../composables/compareNavigation';
import { ElMessage } from 'element-plus';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('../services/api', () => ({ api: invoke, errorMessage: (e: Error) => e.message }));
vi.mock('element-plus', () => ({
  ElMessage: { info: vi.fn(), error: vi.fn(), success: vi.fn() },
  ElMessageBox: { prompt: vi.fn() },
}));
let wrapper: VueWrapper | undefined;
let records: AssetDetail[];
let failRead = '';
let anchorIndex = 124,
  storm = false;
let owner: ReturnType<typeof useCompareNavigation> | undefined;
const restored = vi.fn().mockResolvedValue(true);
beforeEach(() => {
  setActivePinia(createPinia());
  document.body.innerHTML = '';
  failRead = '';
  anchorIndex = 124;
  storm = false;
  restored.mockClear();
  vi.mocked(ElMessage.info).mockClear();
  records = Array.from({ length: 720 }, (_, n) => ({
    ...(structuredClone(golden.assetDetail) as AssetDetail),
    id: `asset-${n}`,
    filename: `owned-${n}.jpg`,
  }));
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, request: any) => {
    if (command === 'query_assets') {
      const start = Number(request.cursor ?? 0);
      return {
        items: structuredClone(records.slice(start, start + 120)),
        total: records.length,
        nextCursor: start + 120 < records.length ? String(start + 120) : null,
        queryFingerprint: JSON.stringify([request.filter, request.sort]),
        catalogEpoch: 1,
      };
    }
    if (command === 'get_asset') {
      if (request.assetId === failRead) throw new Error('owned read failed');
      return structuredClone(records.find((a) => a.id === request.assetId));
    }
    if (command === 'list_trips') return [{ id: 'trip', name: 'Owned trip' }];
    throw new Error(command);
  });
  const app = useApp();
  app.ready = true;
  app.trips = [{ id: 'trip', name: 'Owned trip' } as any];
  app.settings.showInspector = false;
});
afterEach(() => {
  wrapper?.unmount();
  owner?.dispose();
  owner = undefined;
  wrapper = undefined;
  document.body.innerHTML = '';
});
async function setup(path = '/trips/trip') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      ...['/library', '/filter', '/trips/:id'].map((path) => ({ path, component: LibraryPage })),
      { path: '/compare', component: ComparePage },
      { path: '/settings', component: { template: '<p>Settings</p>' } },
    ],
  });
  owner = useCompareNavigation(router);
  await router.push(path);
  await router.isReady();
  wrapper = mount(defineComponent({ components: { RouterView }, template: '<RouterView />' }), {
    attachTo: document.body,
    global: {
      plugins: [router],
      stubs: {
        Icon: true,
        Inspector: true,
        FilterPanel: true,
        LibraryToolbar: true,
        SelectionBar: {
          template: '<button class="enter-compare" @click="$emit(\'compare\')">Compare</button>',
        },
        MediaGrid: defineComponent({
          props: ['items'],
          setup(props, { expose, emit }) {
            const flood = () => {
              if (storm) for (let n = 0; n < 3; n++) emit('loadMore');
            };
            onMounted(flood);
            watch(() => props.items, flood);
            expose({
              captureAnchor: () => ({
                assetId: props.items?.[anchorIndex]?.id ?? props.items?.[0]?.id,
                nearbyIds: (props.items ?? [])
                  .slice(anchorIndex, anchorIndex + 8)
                  .map((a: AssetDetail) => a.id),
                offset: 15,
              }),
              restoreAnchor: (...args: unknown[]) => {
                flood();
                return restored(...args);
              },
            });
            return {};
          },
          template: '<div class="test-grid" />',
        }),
        MediaStage: { props: ['asset'], template: '<div>{{asset.filename}}</div>' },
      },
    },
  });
  await flushPromises();
  return { router, lib: useLibrary() };
}
async function enter() {
  await wrapper!.get('.enter-compare').trigger('click');
  await flushPromises();
}
async function close() {
  const back = wrapper!.findAll('header button,header a').find((b) => /返回/.test(b.text()))!;
  await back.trigger('click');
  await flushPromises();
}

it.each(['/trips/trip', '/filter?showResults=1', '/library'])(
  'returns from compare to %s with its query and explicit selection',
  async (path) => {
    const { router, lib } = await setup(path);
    lib.filter.ratingMin = 3;
    await lib.search();
    lib.selected = new Set(['asset-0', 'asset-1']);
    lib.focusId = 'asset-1';
    const filter = JSON.parse(JSON.stringify(lib.filter));
    await enter();
    expect(router.currentRoute.value.path).toBe('/compare');
    await close();
    expect(router.currentRoute.value.fullPath).toBe(path);
    expect(lib.filter).toEqual(filter);
    expect([...lib.selected]).toEqual(['asset-0', 'asset-1']);
    expect(lib.focusId).toBe('asset-1');
  },
);

it('never borrows a global selection when /compare is entered directly', async () => {
  const { router, lib } = await setup();
  lib.selected = new Set(['asset-0', 'asset-1']);
  await router.push('/settings');
  invoke.mockClear();
  await router.push('/compare');
  await flushPromises();
  expect(invoke.mock.calls.filter(([command]) => command === 'get_asset')).toHaveLength(0);
  expect(wrapper!.text()).toContain('先选出想要对比的照片');
});
it('blocks measurement load-more storms and caps controlled restoration at four pages', async () => {
  const { lib } = await setup();
  for (let n = 0; n < 5; n++) await lib.search(true);
  anchorIndex = 600;
  lib.selected = new Set(['asset-600', 'asset-601']);
  await enter();
  owner!.dirty();
  invoke.mockClear();
  storm = true;
  await close();
  const queries = invoke.mock.calls.filter(([command]) => command === 'query_assets');
  expect(queries.map(([, request]) => request.cursor)).toEqual([null, '120', '240', '360']);
  expect(lib.items).toHaveLength(480);
  expect([...lib.selected]).toEqual([]);
  expect(restored).toHaveBeenCalledWith('asset-0', 0, expect.any(Function), '');
  expect(ElMessage.info).toHaveBeenCalledWith(expect.stringContaining('暂时无法确认'));
  storm = false;
  wrapper!.getComponent(LibraryPage).findComponent({ ref: 'mediaGrid' }).vm.$emit('loadMore');
  await flushPromises();
  expect(lib.items).toHaveLength(600);
});
it('does not run ordinary initialization a second time after a refreshed return', async () => {
  const { lib } = await setup('/filter?showResults=1');
  await lib.search(true);
  lib.selected = new Set(['asset-124', 'asset-125']);
  await enter();
  owner!.dirty();
  invoke.mockClear();
  await close();
  expect(
    invoke.mock.calls.filter(([command, request]) => command === 'query_assets' && !request.cursor),
  ).toHaveLength(1);
  expect(lib.items).toHaveLength(360);
  expect([...lib.selected]).toEqual(['asset-124', 'asset-125']);
  expect(restored).toHaveBeenCalledWith('asset-124', 15, expect.any(Function), '');
});
it('leaves an active entry unconsumed when a later guard cancels navigation', async () => {
  const { router, lib } = await setup('/filter?showResults=1');
  lib.selected = new Set(['asset-0', 'asset-1']);
  await enter();
  const remove = router.beforeResolve((to) => (to.path === '/filter' ? false : undefined));
  expect(await router.push('/filter?showResults=1')).toBeTruthy();
  expect(router.currentRoute.value.path).toBe('/compare');
  remove();
  await close();
  expect(router.currentRoute.value.fullPath).toBe('/filter?showResults=1');
  expect([...lib.selected]).toEqual(['asset-0', 'asset-1']);
});
it('uses fixed IDs on valid Forward, then refuses the same Forward after a new query', async () => {
  const { router, lib } = await setup('/library');
  lib.selected = new Set(['asset-0', 'asset-1']);
  await enter();
  router.back();
  await flushPromises();
  lib.selected = new Set(['asset-3', 'asset-4']);
  router.forward();
  await flushPromises();
  expect(wrapper!.text()).toContain('owned-0.jpg');
  expect(wrapper!.text()).not.toContain('owned-3.jpg');
  router.back();
  await flushPromises();
  lib.setFilter({ ratingMin: 5 });
  await lib.search();
  invoke.mockClear();
  router.forward();
  await flushPromises();
  expect(wrapper!.text()).toContain('先选出想要对比的照片');
  expect(invoke.mock.calls.filter(([command]) => command === 'get_asset')).toHaveLength(0);
});
it('redirects only a confirmed missing trip, while a failed trip read stays retryable', async () => {
  const { router } = await setup('/library');
  const app = useApp();
  app.trips = [];
  app.tripsState = 'ready';
  await router.push('/trips/removed');
  await flushPromises();
  expect(router.currentRoute.value.path).toBe('/library');
  expect(ElMessage.info).toHaveBeenCalledTimes(1);
  const original = invoke.getMockImplementation()!;
  app.tripsState = 'error';
  invoke.mockImplementation(async (command, request) => {
    if (command === 'list_trips') throw new Error('owned trip read failed');
    return original(command, request);
  });
  await router.push('/trips/trip');
  await flushPromises();
  expect(router.currentRoute.value.path).toBe('/trips/trip');
  expect(wrapper!.text()).toContain('owned trip read failed');
  expect(ElMessage.info).toHaveBeenCalledTimes(1);
});
it('preflights a deleted origin before Back and emits its reason only once', async () => {
  const { router, lib } = await setup();
  lib.selected = new Set(['asset-0', 'asset-1']);
  await enter();
  useApp().trips = [];
  useApp().tripsState = 'ready';
  const visited: string[] = [];
  router.afterEach((to, _from, failure) => {
    if (!failure) visited.push(to.path);
  });
  await close();
  expect(visited).toEqual(['/library']);
  expect(lib.filter).toEqual({});
  expect(ElMessage.info).toHaveBeenCalledTimes(1);
  await router.push('/compare');
  await flushPromises();
  expect(router.currentRoute.value.path).toBe('/compare');
  expect(wrapper!.text()).toContain('先选出想要对比的照片');
  expect(ElMessage.info).toHaveBeenCalledTimes(1);
});
it('waits for a pending trip list and retries a failed read without treating it as deletion', async () => {
  const { router } = await setup('/library');
  const original = invoke.getMockImplementation()!;
  let finish!: (value: unknown) => void;
  useApp().trips = [];
  invoke.mockImplementation(async (command, request) =>
    command === 'list_trips'
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : original(command, request),
  );
  const reading = useApp().loadTrips();
  await router.push('/trips/trip');
  await flushPromises();
  expect(wrapper!.text()).toContain('正在读取旅行相册');
  expect(router.currentRoute.value.path).toBe('/trips/trip');
  finish([{ id: 'trip', name: 'Recovered trip' }]);
  await reading;
  await flushPromises();
  expect(wrapper!.text()).toContain('Recovered trip');
  expect(ElMessage.info).not.toHaveBeenCalled();
});
it('abandons old restore selection and focus after actual user input', async () => {
  const { lib } = await setup('/library');
  lib.selected = new Set(['asset-0', 'asset-1']);
  await enter();
  owner!.dirty();
  const original = invoke.getMockImplementation()!;
  let finish!: () => void;
  invoke.mockImplementation(async (command, request) => {
    if (command === 'query_assets')
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    return original(command, request);
  });
  await close();
  await wrapper!.get('.library-page').trigger('pointerdown');
  lib.selected = new Set(['asset-7']);
  lib.focusId = 'asset-7';
  finish();
  await flushPromises();
  expect([...lib.selected]).toEqual(['asset-7']);
  expect(lib.focusId).toBe('asset-7');
  expect(restored).not.toHaveBeenCalled();
  expect(owner!.initializing.value).toBe(false);
});
it('never lets a late A query replace the results or focus of B', async () => {
  const { router, lib } = await setup('/filter?showResults=1');
  lib.selected = new Set(['asset-0', 'asset-1']);
  await enter();
  owner!.dirty();
  const original = invoke.getMockImplementation()!;
  let releaseA!: () => void,
    hold = true;
  invoke.mockImplementation(async (command, request) => {
    if (command === 'query_assets' && hold)
      await new Promise<void>((resolve) => {
        releaseA = resolve;
      });
    return original(command, request);
  });
  await close();
  hold = false;
  lib.setFilter({ keyword: 'B' });
  await router.push('/library');
  await flushPromises();
  lib.selected = new Set(['asset-9']);
  lib.focusId = 'asset-9';
  const fingerprint = lib.fingerprint;
  releaseA();
  await flushPromises();
  expect(lib.filter).toEqual({ keyword: 'B' });
  expect(lib.fingerprint).toBe(fingerprint);
  expect([...lib.selected]).toEqual(['asset-9']);
  expect(lib.focusId).toBe('asset-9');
  expect(restored).not.toHaveBeenCalled();
});
it('falls back by nearby ID after membership changes, without selecting a replacement', async () => {
  const { lib } = await setup('/library');
  await lib.search(true);
  lib.selected = new Set(['asset-124', 'asset-125']);
  lib.focusId = 'asset-124';
  await enter();
  records = records.filter((asset) => !['asset-124', 'asset-125'].includes(asset.id));
  owner!.dirty();
  await close();
  expect([...lib.selected]).toEqual([]);
  expect(restored).toHaveBeenCalledWith('asset-126', 0, expect.any(Function), '');
  expect(ElMessage.info).toHaveBeenCalledWith(expect.stringContaining('暂时无法确认'));
});
it('invalidates a returned entry even when a new explicit query has identical rules', async () => {
  const { router, lib } = await setup('/library');
  lib.selected = new Set(['asset-0', 'asset-1']);
  await enter();
  router.back();
  await flushPromises();
  lib.setFilter({});
  await lib.search();
  router.forward();
  await flushPromises();
  expect(wrapper!.text()).toContain('先选出想要对比的照片');
});
it('does not let an older cancelled comparison entry invalidate the newer one', async () => {
  const { router, lib } = await setup('/library');
  lib.selected = new Set(['asset-0', 'asset-1']);
  const first = owner!.enter({ assetId: 'asset-0', nearbyIds: [], offset: 0 }, 'none');
  lib.selected = new Set(['asset-2', 'asset-3']);
  const second = owner!.enter({ assetId: 'asset-2', nearbyIds: [], offset: 0 }, 'none');
  await Promise.all([first, second]);
  await flushPromises();
  expect(router.currentRoute.value.path).toBe('/compare');
  expect(wrapper!.text()).toContain('owned-2.jpg');
  expect(wrapper!.text()).not.toContain('owned-0.jpg');
});
it('keeps a carried trip query when the library is mounted from another page', async () => {
  useLibrary().setFilter({ collectionId: 'trip', ratingMin: 3 });
  const { lib } = await setup('/library');
  expect(lib.filter).toEqual({ collectionId: 'trip', ratingMin: 3 });
});
it('ignores repeat return requests during the same navigation', async () => {
  const { router, lib } = await setup('/filter?showResults=1');
  lib.selected = new Set(['asset-0', 'asset-1']);
  await enter();
  const visits: string[] = [];
  router.afterEach((to, _from, failure) => {
    if (!failure) visits.push(to.fullPath);
  });
  await Promise.all([owner!.close(), owner!.close(), owner!.close()]);
  await flushPromises();
  expect(visits).toEqual(['/filter?showResults=1']);
  expect([...lib.selected]).toEqual(['asset-0', 'asset-1']);
});
it('retries a failed return query through the same bounded owner', async () => {
  const { lib } = await setup('/filter?showResults=1');
  await lib.search(true);
  lib.selected = new Set(['asset-124', 'asset-125']);
  await enter();
  owner!.dirty();
  const original = invoke.getMockImplementation()!;
  let fail = true;
  invoke.mockImplementation(async (command, request) => {
    if (command === 'query_assets' && fail) throw new Error('owned query failed');
    return original(command, request);
  });
  await close();
  expect(wrapper!.text()).toContain('owned query failed');
  fail = false;
  invoke.mockClear();
  await wrapper!
    .findAll('button')
    .find((button) => button.text() === '刷新结果')!
    .trigger('click');
  await flushPromises();
  expect(invoke.mock.calls.filter(([command]) => command === 'query_assets')).toHaveLength(3);
  expect([...lib.selected]).toEqual(['asset-124', 'asset-125']);
});
it('focuses the result heading when the original card cannot be visibly focused', async () => {
  const { lib } = await setup('/library');
  lib.selected = new Set(['asset-0', 'asset-1']);
  lib.focusId = 'asset-1';
  await enter();
  restored.mockResolvedValueOnce(false);
  await close();
  expect(document.activeElement?.tagName).toBe('H1');
  expect(lib.focusId).toBe('');
  expect([...lib.selected]).toEqual(['asset-0', 'asset-1']);
});
it('ignores arbitrary return URLs and only returns to an allowed route', async () => {
  const { router, lib } = await setup('/library?returnUrl=https://example.invalid/');
  lib.selected = new Set(['asset-0', 'asset-1']);
  await enter();
  await close();
  expect(router.currentRoute.value.fullPath).toBe('/library');
});
it('resets to the default library once even when a missing-trip redirect duplicates the current route', async () => {
  const { router, lib } = await setup('/library');
  lib.setFilter({ favorite: true });
  await lib.search();
  useApp().tripsState = 'ready';
  invoke.mockClear();
  await router.push('/trips/removed');
  await flushPromises();
  expect(router.currentRoute.value.path).toBe('/library');
  expect(lib.filter).toEqual({});
  expect(invoke.mock.calls.filter(([command]) => command === 'query_assets')).toHaveLength(1);
  expect(ElMessage.info).toHaveBeenCalledTimes(1);
});
it('handles a malformed trip bookmark without throwing inside the navigation guard', async () => {
  const { router } = await setup('/library');
  useApp().tripsState = 'ready';
  await router.push('/trips/%');
  await flushPromises();
  expect(router.currentRoute.value.path).toBe('/library');
  expect(ElMessage.info).toHaveBeenCalledTimes(1);
});

it('preserves an already loaded third page when returning without mutations', async () => {
  const { lib } = await setup();
  await lib.search(true);
  await lib.search(true);
  lib.selected = new Set(['asset-245', 'asset-246']);
  lib.focusId = 'asset-245';
  await enter();
  invoke.mockClear();
  await close();
  expect(lib.items).toHaveLength(360);
  expect(invoke.mock.calls.filter(([command]) => command === 'query_assets')).toHaveLength(0);
  expect([...lib.selected]).toEqual(['asset-245', 'asset-246']);
});

it('keeps readable panes when one record fails instead of displaying an empty selection', async () => {
  const { lib } = await setup('/library');
  lib.selected = new Set(['asset-0', 'asset-1', 'asset-2']);
  failRead = 'asset-1';
  await enter();
  expect(wrapper!.findAll('.compare-item')).toHaveLength(3);
  expect(wrapper!.text()).toContain('owned-0.jpg');
  expect(wrapper!.text()).toContain('owned-2.jpg');
  expect(wrapper!.text()).toContain('owned read failed');
});
