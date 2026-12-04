import { computed, onMounted, onUnmounted, reactive, shallowRef } from 'vue';
import { useRouter } from 'vue-router';
import { useLibrary } from '../stores/library';
import { api, errorMessage } from '../services/api';
import type { AssetDetail, ReviewPatch } from '../services/contracts';
import { useMediaKeyboard } from './keyboard';
import { useCompareNavigation } from './compareNavigation';

type Pane = {
  id: string;
  asset: AssetDetail | null;
  reading: boolean;
  state: 'loading' | 'ready' | 'read-error' | 'refresh-error' | 'failed' | 'uncertain';
  error: string;
};
type View = { zoom: number; actualPixels: boolean; pan: { x: number; y: number } };
const fit = (): View => ({ zoom: 1, actualPixels: false, pan: { x: 0, y: 0 } });
const definiteErrors = new Set([
  'INVALID_FILTER',
  'INVALID_SELECTION',
  'ASSET_NOT_FOUND',
  'DB_CONFLICT',
  'SNAPSHOT_EXPIRED',
]);
const WAITING = '保存仍未确认。可继续等待，或离开后核对；未提交的排队操作将取消。';
function definite(error: unknown) {
  return !!error && typeof error === 'object' && 'code' in error && definiteErrors.has(String(error.code));
}
export function useCompare() {
  const lib = useLibrary(),
    router = useRouter(),
    navigation = useCompareNavigation(router);
  const ids = navigation.compareIds();
  const panes = shallowRef<Pane[]>(
    ids.map((id) => ({ id, asset: null, reading: false, state: 'loading', error: '' })),
  );
  const active = shallowRef(ids[0] ?? ''),
    pending = shallowRef(0),
    navigating = shallowRef(false);
  const issue = shallowRef(''),
    issueDetail = shallowRef(''),
    uncertain = shallowRef(false),
    timedOut = shallowRef(false);
  const sync = shallowRef(true),
    shared = reactive(fit()),
    views = reactive<Record<string, View>>({});
  const busy = computed(() => pending.value > 0 || navigating.value);
  const checking = computed(() => panes.value.some((pane) => pane.reading));
  const activeAsset = computed(() => panes.value.find((pane) => pane.id === active.value)?.asset);
  const currentView = computed(() => view(active.value));
  const reads = new Map<string, number>();
  const uncertainIds = new Set<string>();
  let alive = true,
    actions: Promise<unknown> = Promise.resolve(),
    allowLeave = false;
  let leaveAttempt: Promise<boolean> | undefined;
  function update(id: string, patch: Partial<Pane>) {
    if (alive) panes.value = panes.value.map((pane) => (pane.id === id ? { ...pane, ...patch } : pane));
  }
  function activate(id: string) {
    if (!navigating.value) active.value = id;
  }
  function view(id: string): View {
    return sync.value ? shared : (views[id] ?? fit());
  }
  function setView(id: string, patch: Partial<View>) {
    if (sync.value) Object.assign(shared, patch);
    else views[id] = { ...view(id), ...patch };
  }
  function togglePixels() {
    if (!activeAsset.value || activeAsset.value.mediaKind === 'video') return;
    setView(active.value, { actualPixels: !currentView.value.actualPixels, zoom: 1, pan: { x: 0, y: 0 } });
  }
  async function read(id: string, afterCommit = false) {
    const committed = afterCommit || panes.value.find((pane) => pane.id === id)?.state === 'refresh-error';
    const seq = (reads.get(id) ?? 0) + 1;
    reads.set(id, seq);
    update(id, { reading: true });
    try {
      const asset = await api('get_asset', { assetId: id });
      if (!alive || reads.get(id) !== seq) return false;
      const wasUncertain = uncertainIds.has(id);
      update(id, {
        asset,
        state: wasUncertain ? 'uncertain' : 'ready',
        error: wasUncertain ? '已读取当前状态；上次提交结果仍未确认，请稍后在图库核对。' : '',
      });
      return true;
    } catch (error) {
      if (alive && reads.get(id) === seq)
        update(id, {
          state: uncertainIds.has(id) ? 'uncertain' : committed ? 'refresh-error' : 'read-error',
          error: errorMessage(error),
        });
      return false;
    } finally {
      if (alive && reads.get(id) === seq) update(id, { reading: false });
    }
  }
  function canMark(id: string) {
    return (
      !uncertain.value &&
      !timedOut.value &&
      !navigating.value &&
      panes.value.some((pane) => pane.id === id && pane.state === 'ready' && !pane.reading)
    );
  }
  function enqueue(action: () => Promise<void>) {
    if (!alive || navigating.value || uncertain.value || timedOut.value) return;
    pending.value++;
    actions = actions
      .catch(() => {})
      .then(async () => {
        if (!alive || uncertain.value) return;
        await action();
      })
      .finally(() => {
        if (alive) {
          pending.value--;
          if (!pending.value && timedOut.value && !uncertain.value) {
            timedOut.value = false;
            if (issue.value === WAITING) issue.value = '';
          }
        }
      });
  }
  function mark(id: string, patch: ReviewPatch | (() => ReviewPatch)) {
    if (!canMark(id)) return;
    navigation.dirty();
    enqueue(async () => {
      // Each accepted action calls apply once; apply supplies a fresh UUID.
      const value = typeof patch === 'function' ? patch() : patch;
      try {
        const result = await lib.apply(value, { kind: 'explicit', assetIds: [id] });
        if (!alive) return;
        if (result.conflicts.length) {
          update(id, { state: 'failed', error: '照片已有后续修改，请先核对当前状态。' });
          issue.value = '部分操作未提交，请核对照片状态。';
          return;
        }
        const asset = panes.value.find((pane) => pane.id === id)?.asset;
        if (asset) update(id, { asset: { ...asset, review: { ...asset.review, ...value } } });
      } catch (error) {
        if (!alive) return;
        const known = definite(error);
        if (!known) uncertainIds.add(id);
        update(id, { state: known ? 'failed' : 'uncertain', error: errorMessage(error) });
        uncertain.value = !known;
        issue.value = known
          ? '操作未提交，请核对照片状态。'
          : '提交结果未确认。请核对状态；不会自动重复提交。';
        return;
      }
      await read(id, true);
    });
  }
  function undo() {
    if (!ids.length) return;
    if (!lib.history.length && !pending.value) return;
    navigation.dirty();
    enqueue(async () => {
      try {
        await lib.undo();
      } catch (error) {
        if (alive) {
          uncertain.value = !definite(error);
          issue.value = '撤销未确认，请核对状态；不会自动重试。';
          issueDetail.value = errorMessage(error);
        }
        return;
      }
      if (alive) await Promise.all(ids.map((id) => read(id, true)));
    });
  }
  function gate(): Promise<boolean> {
    if (allowLeave) {
      navigating.value = true;
      return Promise.resolve(true);
    }
    if (leaveAttempt) return leaveAttempt;
    navigating.value = true;
    leaveAttempt = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let passed = false;
      try {
        const finished = await Promise.race([
          actions.then(
            () => true,
            () => false,
          ),
          new Promise<false>((resolve) => {
            timer = setTimeout(() => resolve(false), 8000);
          }),
        ]);
        if (!alive) return true;
        if (!finished) {
          timedOut.value = true;
          issue.value = WAITING;
          return false;
        }
        if (
          issue.value ||
          panes.value.some((pane) => ['refresh-error', 'failed', 'uncertain'].includes(pane.state))
        ) {
          issue.value ||= '部分照片状态尚未核实。可重新读取，或离开后在图库核对。';
          return false;
        }
        passed = true;
        return true;
      } finally {
        if (timer) clearTimeout(timer);
        if (alive && !passed) navigating.value = false;
        leaveAttempt = undefined;
      }
    })();
    return leaveAttempt;
  }
  navigation.setLeaveGate(gate);
  const removeAfter = router.afterEach((_to, _from, failure) => {
    if (alive) {
      navigating.value = false;
      if (failure) allowLeave = false;
    }
  });
  function close() {
    void navigation.close();
  }
  function leaveAnyway() {
    allowLeave = true;
    close();
  }
  async function check() {
    await Promise.all(ids.map((id) => read(id)));
    if (alive && !uncertain.value && panes.value.every((pane) => pane.state === 'ready')) issue.value = '';
  }
  useMediaKeyboard((key, event) => {
    if (key === 'escape') {
      event.preventDefault();
      close();
      return;
    }
    if (key === 'undo') {
      event.preventDefault();
      undo();
      return;
    }
    if (key === ' ') {
      if (activeAsset.value?.mediaKind !== 'video') {
        event.preventDefault();
        togglePixels();
      }
      return;
    }
    const id = active.value;
    const patch =
      key === 'p'
        ? { pickState: 'keep' as const }
        : key === 'x'
          ? { pickState: 'reject' as const }
          : key === 'u'
            ? { pickState: 'maybe' as const }
            : key === 'f'
              ? () => ({ isFavorite: !panes.value.find((pane) => pane.id === id)?.asset?.review.isFavorite })
              : /^[0-5]$/.test(key)
                ? { rating: Number(key) }
                : null;
    if (patch && canMark(id)) {
      event.preventDefault();
      mark(id, patch);
    }
  });
  onMounted(() => {
    void Promise.all(ids.map((id) => read(id)));
  });
  onUnmounted(() => {
    alive = false;
    removeAfter();
    navigation.setLeaveGate(undefined);
  });
  return {
    lib,
    panes,
    active,
    activeAsset,
    busy,
    checking,
    navigating,
    issue,
    issueDetail,
    uncertain,
    sync,
    currentView,
    activate,
    view,
    setView,
    togglePixels,
    canMark,
    mark,
    undo,
    read,
    close,
    leaveAnyway,
    check,
  };
}
