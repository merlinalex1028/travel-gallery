import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { flushPromises, mount } from '@vue/test-utils';
import ComparePage from '../pages/ComparePage.vue';
import { useLibrary } from '../stores/library';
import { useCompareNavigation } from '../composables/compareNavigation';
import type { AssetDetail } from '../services/contracts';
import golden from '../../tests/fixtures/contracts.json';
import MediaStage from '../components/MediaStage.vue';
import { setLocale } from '../i18n';
const invoke = vi.hoisted(() => vi.fn());
vi.mock('../services/api', () => ({ api: invoke, errorMessage: (e: Error) => e.message }));
vi.mock('element-plus', () => ({ ElMessage: { info: vi.fn(), success: vi.fn(), error: vi.fn() } }));
let records: AssetDetail[];
const mounted: { unmount(): void }[] = [];
const owners: ReturnType<typeof useCompareNavigation>[] = [];
afterEach(() => {
  mounted.splice(0).forEach((wrapper) => wrapper.unmount());
  owners.splice(0).forEach((owner) => owner.dispose());
  vi.useRealTimers();
  setLocale('zh-CN');
  document.body.innerHTML = '';
});
beforeEach(() => {
  setActivePinia(createPinia());
  invoke.mockReset();
  records = ['a', 'b', 'c', 'd'].map((id) => ({
    ...(structuredClone(golden.assetDetail) as AssetDetail),
    id,
    filename: `${id}.jpg`,
  }));
  const batches = new Map<string, { assetId: string; before: AssetDetail['review'] }>();
  const receipts = new Map<string, { payload: string; result: unknown }>();
  let revision = 0;
  invoke.mockImplementation(async (command: string, r: any) => {
    if (command === 'get_asset') return structuredClone(records.find((a) => a.id === r.assetId));
    if (command === 'query_assets')
      return { items: structuredClone(records), total: 4, nextCursor: null, queryFingerprint: 'all' };
    if (command === 'apply_review_batch') {
      const receipt = receipts.get(r.clientMutationId);
      if (receipt) {
        expect(receipt.payload).toBe(JSON.stringify(r));
        return receipt.result;
      }
      const asset = records.find((a) => a.id === r.target.assetIds[0])!;
      const id = `batch-${++revision}`;
      batches.set(id, { assetId: asset.id, before: structuredClone(asset.review) });
      Object.assign(asset.review, r.patch, { revision: asset.review.revision + 1 });
      const result = { changeBatchId: id, affectedCount: 1, unchangedCount: 0, conflicts: [] };
      receipts.set(r.clientMutationId, { payload: JSON.stringify(r), result });
      return result;
    }
    if (command === 'undo_review_batch') {
      const batch = batches.get(r.changeBatchId)!;
      const asset = records.find((a) => a.id === batch.assetId)!;
      asset.review = { ...batch.before, revision: asset.review.revision + 1 };
      return { changeBatchId: r.changeBatchId, restoredCount: 1, skippedCount: 0 };
    }
    throw new Error(command);
  });
});
async function setup() {
  const lib = useLibrary();
  lib.selected = new Set(records.map((a) => a.id));
  const router = createRouter({
    history: createMemoryHistory(),
    routes: ['/compare', '/library'].map((path) => ({ path, component: { render: () => null } })),
  });
  await router.push('/library');
  await router.isReady();
  const navigation = useCompareNavigation(router);
  owners.push(navigation);
  await navigation.enter({ assetId: 'a', nearbyIds: ['a', 'b'], offset: 0 }, 'none');
  const wrapper = mount(ComparePage, {
    attachTo: document.body,
    global: {
      plugins: [router],
      stubs: {
        MediaStage: {
          props: ['asset', 'zoom', 'actualPixels', 'syncPan'],
          template: '<div>{{asset.filename}}</div>',
        },
      },
    },
  });
  mounted.push(wrapper);
  await flushPromises();
  return { wrapper, lib, router };
}
it('marks only the chosen fourth pane and refreshes every pane after the undo button', async () => {
  const { wrapper, lib } = await setup();
  expect(wrapper.findAll('article')).toHaveLength(4);
  await wrapper.findAll('article')[3]!.get('button').trigger('click');
  await flushPromises();
  expect(records.map((a) => a.review.pickState)).toEqual(['unreviewed', 'unreviewed', 'unreviewed', 'keep']);
  expect(wrapper.findAll('article')[3]!.get('.pick-controls button').attributes('aria-pressed')).toBe('true');
  await wrapper
    .findAll('header button')
    .find((b) => b.text() === '撤销')!
    .trigger('click');
  await flushPromises();
  expect(records.every((a) => a.review.pickState === 'unreviewed')).toBe(true);
  expect(
    wrapper
      .findAll('article')
      .every((p) => p.get('.pick-controls button').attributes('aria-pressed') === 'false'),
  ).toBe(true);
  expect(lib.history).toEqual([]);
});
function key(value: string, init: KeyboardEventInit = {}) {
  document.dispatchEvent(
    new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...init }),
  );
}
it('accepts repeated keep actions with separate UUIDs and commits keep after undo again', async () => {
  const { lib } = await setup();
  key('p');
  await flushPromises();
  key('z', { ctrlKey: true });
  await flushPromises();
  key('p');
  await flushPromises();
  key('p');
  await flushPromises();
  const calls = invoke.mock.calls.filter(([command]) => command === 'apply_review_batch');
  expect(calls).toHaveLength(3);
  expect(new Set(calls.map(([, request]) => request.clientMutationId)).size).toBe(3);
  expect(calls.every(([, request]) => request.target.assetIds.join() === 'a')).toBe(true);
  expect(records[0]!.review.pickState).toBe('keep');
  expect(records.slice(1).every((record) => record.review.pickState === 'unreviewed')).toBe(true);
  expect(lib.history).toHaveLength(2);
});
it('keeps an explicit RPC replay idempotent while new actions get new receipts', async () => {
  const { lib } = await setup();
  const target = { kind: 'explicit' as const, assetIds: ['a'] };
  const retry = { clientMutationId: crypto.randomUUID() };
  const first = await lib.apply({ pickState: 'keep' }, target, retry);
  const replay = await lib.apply({ pickState: 'keep' }, target, retry);
  const next = await lib.apply({ pickState: 'keep' }, target);
  expect(first.changeBatchId).toBe(replay.changeBatchId);
  expect(next.changeBatchId).not.toBe(first.changeBatchId);
  expect(records[0]!.review.revision).toBe(2);
  expect(lib.history).toHaveLength(2);
});
it('binds queued favorites to their pane and toggles from the preceding committed value', async () => {
  const { wrapper } = await setup();
  key('f');
  key('f');
  await wrapper.findAll('article')[2]!.trigger('focusin');
  key('p');
  await flushPromises();
  expect(records[0]!.review.isFavorite).toBe(false);
  expect(records[2]!.review.pickState).toBe('keep');
  expect(
    invoke.mock.calls
      .filter(([command]) => command === 'apply_review_batch')
      .map(([, request]) => request.target.assetIds),
  ).toEqual([['a'], ['a'], ['c']]);
});
it('only rereads after a successful write whose detail refresh failed', async () => {
  const { wrapper } = await setup();
  const original = invoke.getMockImplementation()!;
  let fail = true;
  invoke.mockImplementation(async (command, request) => {
    if (command === 'get_asset' && request.assetId === 'a' && fail) throw new Error('refresh failed');
    return original(command, request);
  });
  key('p');
  await flushPromises();
  expect(wrapper.text()).toContain('已保存，当前显示尚未核实');
  fail = false;
  await wrapper
    .findAll('article')[0]!
    .findAll('button')
    .find((b) => b.text() === '核对照片状态')!
    .trigger('click');
  await flushPromises();
  expect(invoke.mock.calls.filter(([command]) => command === 'apply_review_batch')).toHaveLength(1);
  expect(wrapper.findAll('article')[0]!.get('.pick-controls button').attributes('aria-pressed')).toBe('true');
});
it('offers verification rather than another mutation after an unknown result', async () => {
  const { wrapper, router } = await setup();
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command, request) => {
    if (command === 'apply_review_batch') throw new Error('acknowledgment lost');
    return original(command, request);
  });
  key('p');
  await flushPromises();
  key('p');
  await wrapper
    .findAll('article')[0]!
    .findAll('button')
    .find((b) => b.text() === '核对照片状态')!
    .trigger('click');
  await flushPromises();
  key('p');
  await flushPromises();
  expect(invoke.mock.calls.filter(([command]) => command === 'apply_review_batch')).toHaveLength(1);
  key('Escape');
  await flushPromises();
  expect(router.currentRoute.value.path).toBe('/compare');
  await wrapper
    .get('.compare-notice')
    .findAll('button')
    .find((b) => b.text() === '离开后核对')!
    .trigger('click');
  await flushPromises();
  expect(router.currentRoute.value.path).toBe('/library');
});
it('waits for the accepted write before navigation and accepts no new actions in that gate', async () => {
  const { router } = await setup();
  const original = invoke.getMockImplementation()!;
  let finish!: () => void;
  invoke.mockImplementation(async (command, request) => {
    if (command === 'apply_review_batch')
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    return original(command, request);
  });
  key('p');
  await flushPromises();
  const leaving = router.push('/library');
  await flushPromises();
  key('x');
  expect(router.currentRoute.value.path).toBe('/compare');
  finish();
  await leaving;
  await flushPromises();
  expect(router.currentRoute.value.path).toBe('/library');
  expect(invoke.mock.calls.filter(([command]) => command === 'apply_review_batch')).toHaveLength(1);
});
it('preserves sync scope and changes only the active pane after child focus', async () => {
  const { wrapper } = await setup();
  const stages = wrapper.findAllComponents(MediaStage);
  stages[0]!.vm.$emit('zoom', 2);
  await flushPromises();
  expect(stages.every((stage) => stage.props('zoom') === 2)).toBe(true);
  await wrapper.get('input[type="checkbox"]').setValue(false);
  stages[2]!.vm.$emit('zoom', 3);
  await flushPromises();
  expect(stages.map((stage) => stage.props('zoom'))).toEqual([1, 1, 3, 1]);
  wrapper.findAll('article')[2]!.get('button').element.focus();
  key('p');
  await flushPromises();
  expect(records[2]!.review.pickState).toBe('keep');
  expect(records.filter((asset) => asset.review.pickState === 'keep')).toHaveLength(1);
  const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
  wrapper.get('header button').element.dispatchEvent(space);
  expect(space.defaultPrevented).toBe(false);
  const checkbox = wrapper.get('input').element;
  checkbox.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }));
  await flushPromises();
  expect(records.every((asset) => asset.review.pickState !== 'reject')).toBe(true);
});
it('renders confirmed-save errors in English and can switch the status back to Chinese', async () => {
  const { wrapper } = await setup();
  setLocale('en-US');
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command, request) => {
    if (command === 'get_asset') throw new Error('owned read failed');
    return original(command, request);
  });
  key('p');
  await flushPromises();
  expect(wrapper.text()).toContain('Saved; displayed details need checking');
  setLocale('zh-CN');
  await flushPromises();
  expect(wrapper.text()).toContain('已保存，当前显示尚未核实');
});
it('allows an explicit departure after a bounded wait without repeating the mutation', async () => {
  const { wrapper, router } = await setup();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const original = invoke.getMockImplementation()!;
  let finish!: () => void;
  invoke.mockImplementation(async (command, request) => {
    if (command === 'apply_review_batch')
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    return original(command, request);
  });
  key('p');
  await flushPromises();
  const attempt = router.push('/library');
  await flushPromises();
  await vi.advanceTimersByTimeAsync(8001);
  await attempt;
  expect(router.currentRoute.value.path).toBe('/compare');
  expect(wrapper.text()).toContain('保存仍未确认');
  await wrapper
    .get('.compare-notice')
    .findAll('button')
    .find((b) => b.text() === '离开后核对')!
    .trigger('click');
  await flushPromises();
  expect(router.currentRoute.value.path).toBe('/library');
  wrapper.unmount();
  finish();
  await flushPromises();
  expect(invoke.mock.calls.filter(([command]) => command === 'apply_review_batch')).toHaveLength(1);
});
it('keeps the write gate closed through a later asynchronous navigation guard', async () => {
  const { router } = await setup();
  let finish!: () => void;
  router.beforeResolve(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const leaving = router.push('/library');
  await flushPromises();
  key('p');
  await flushPromises();
  expect(invoke.mock.calls.filter(([command]) => command === 'apply_review_batch')).toHaveLength(0);
  finish();
  await leaving;
});
it('clears a waiting timeout after its accepted operation is actually confirmed', async () => {
  const { wrapper, router } = await setup();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const original = invoke.getMockImplementation()!;
  let finish!: () => void;
  invoke.mockImplementation(async (command, request) => {
    if (command === 'apply_review_batch')
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    return original(command, request);
  });
  key('p');
  await flushPromises();
  const leaving = router.push('/library');
  await flushPromises();
  await vi.advanceTimersByTimeAsync(8001);
  await leaving;
  expect(wrapper.text()).toContain('保存仍未确认');
  finish();
  await flushPromises();
  expect(wrapper.text()).not.toContain('保存仍未确认');
  await router.push('/library');
  expect(router.currentRoute.value.path).toBe('/library');
  expect(invoke.mock.calls.filter(([command]) => command === 'apply_review_batch')).toHaveLength(1);
});
it('uses the confirmed favorite value for a queued toggle even if its first reread fails', async () => {
  await setup();
  const original = invoke.getMockImplementation()!;
  let failed = false;
  invoke.mockImplementation(async (command, request) => {
    if (command === 'get_asset' && request.assetId === 'a' && !failed) {
      failed = true;
      throw new Error('owned refresh failed once');
    }
    return original(command, request);
  });
  key('f');
  key('f');
  await flushPromises();
  const writes = invoke.mock.calls.filter(([command]) => command === 'apply_review_batch');
  expect(writes.map(([, request]) => request.patch.isFavorite)).toEqual([true, false]);
  expect(new Set(writes.map(([, request]) => request.clientMutationId)).size).toBe(2);
  expect(records[0]!.review.isFavorite).toBe(false);
});
it('preserves a long filename in both accessible card and current-target names', async () => {
  const filename = `${'owned-long-旅行-'.repeat(24)}.jpg`;
  records[3]!.filename = filename;
  const { wrapper } = await setup();
  await wrapper.findAll('article')[3]!.trigger('focusin');
  expect(wrapper.get('.compare-current').attributes('title')).toBe(filename);
  expect(wrapper.findAll('article')[3]!.attributes('aria-label')).toContain(filename);
  expect(
    invoke.mock.calls.some(([command]) => ['get_asset_metadata', 'resolve_original'].includes(command)),
  ).toBe(false);
});
it('queues shortcut undo after a marking command that has not finished yet', async () => {
  const { wrapper, lib } = await setup();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
  document.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true }),
  );
  await flushPromises();
  expect(
    invoke.mock.calls
      .filter((c) => ['apply_review_batch', 'undo_review_batch'].includes(c[0]))
      .map((c) => c[0]),
  ).toEqual(['apply_review_batch', 'undo_review_batch']);
  expect(records[0]!.review.isFavorite).toBe(false);
  expect(lib.history).toEqual([]);
  expect(records[0]!.review.revision).toBe(2);
});
