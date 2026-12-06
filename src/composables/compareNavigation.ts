import { effectScope, nextTick, shallowRef, watch } from 'vue';
import type { Pinia } from 'pinia';
import type { RouteLocationNormalizedLoaded, RouteLocationNormalized, Router } from 'vue-router';
import { isNavigationFailure, NavigationFailureType } from 'vue-router';
import { ElMessage } from 'element-plus';
import { tr } from '../i18n';
import { useApp } from '../stores/app';
import { useLibrary } from '../stores/library';
import type { AssetFilter, AssetSort } from '../services/contracts';

export type GridAnchor = { assetId?: string; nearbyIds: string[]; offset: number };
export type GridHandle = {
  captureAnchor(): GridAnchor;
  restoreAnchor(id: string, offset: number, current: () => boolean, focusId?: string): Promise<boolean>;
};
type LibraryView = {
  path: string;
  previousPath?: string;
  groupBy: { value: 'day' | 'month' | 'none' };
  grid: () => GridHandle | null;
  heading: () => HTMLElement | null;
};
type Entry = {
  kind: 'compare' | 'viewer';
  token: string;
  path: string;
  filter: AssetFilter;
  sort: AssetSort;
  ids: string[];
  focusId: string;
  anchor: GridAnchor;
  groupBy: 'day' | 'month' | 'none';
  pages: number;
  epoch: number;
  createdAt: number;
  position?: number;
  dirty: boolean;
  phase: 'active' | 'restoring' | 'returned' | 'invalid';
};
const owners = new WeakMap<Router, ReturnType<typeof createOwner>>();
const CACHE_TTL = 5 * 60_000;
const REMOVED_TRIP = '原旅行相册已不存在，已回到图库。';
const LOST_CONTEXT = '对比入口已失效，已回到图库。';
function queryKey(lib: ReturnType<typeof useLibrary>) {
  return JSON.stringify([lib.filter, lib.sort]);
}
function trustedPath(router: Router, route: RouteLocationNormalized | RouteLocationNormalizedLoaded) {
  if (!['/library', '/filter'].includes(route.path) && !/^\/trips\/[^/]+$/.test(route.path)) return null;
  return router.resolve({
    path: route.path,
    query: route.path === '/filter' && route.query.showResults === '1' ? { showResults: '1' } : {},
  }).fullPath;
}
export function useCompareNavigation(router: Router, pinia?: Pinia) {
  let owner = owners.get(router);
  if (!owner) {
    owner = createOwner(router, pinia);
    owners.set(router, owner);
  }
  return owner;
}
function createOwner(router: Router, pinia?: Pinia) {
  const lib = useLibrary(pinia),
    app = useApp(pinia);
  const entry = shallowRef<Entry | null>(null),
    initializing = shallowRef(false),
    initializationRevision = shallowRef(0);
  const scope = effectScope(true);
  let ownQueryChange = false,
    generation = 0,
    queryGeneration = -1;
  let runningPath = '',
    running: Promise<void> | undefined;
  let restoring = false,
    leaving: (() => Promise<boolean>) | undefined;
  let compareToken = '',
    closing = false;
  let intent: { token: string; path: string; navigation: object } | undefined;
  let notice: { token: string; text: string } | undefined;
  let resetIntent: { token: string; confirmed: boolean } | undefined;
  function deliverNotice() {
    if (!notice) return;
    invalidate();
    if (resetIntent?.token === notice.token) {
      resetIntent.confirmed = true;
      initializationRevision.value++;
    }
    ElMessage.info(tr(notice.text));
    notice = undefined;
  }
  function invalidate() {
    if (entry.value) entry.value.phase = 'invalid';
  }
  function stop() {
    generation++;
    if (initializing.value) lib.cancelSearch(queryGeneration);
    initializing.value = false;
    restoring = false;
    running = undefined;
    runningPath = '';
  }
  scope.run(() => {
    watch(
      [lib.filter, lib.sort, () => lib.filterRevision],
      () => {
        if (!ownQueryChange) {
          invalidate();
          if (restoring) stop();
        }
      },
      { deep: true, flush: 'sync' },
    );
  });
  function tripMissing(path: string) {
    const match = /^\/trips\/([^/?]+)$/.exec(path.split('?')[0]!);
    if (!match || app.tripsState !== 'ready') return false;
    let id = match[1]!;
    try {
      id = decodeURIComponent(id);
    } catch {
      /* Keep malformed escapes literal. */
    }
    return !app.trips.some((trip) => trip.id === id);
  }
  function fallback(text: string) {
    notice = { token: crypto.randomUUID(), text };
    resetIntent = { token: notice.token, confirmed: false };
    return { path: '/library', replace: true, force: true, state: { tgCompareNotice: notice.token } };
  }
  const removeResolve = router.beforeResolve((to, from) => {
    if (tripMissing(to.path)) return fallback(REMOVED_TRIP);
    const saved = entry.value;
    if (
      (from.path === '/compare' || from.path.startsWith('/viewer/')) &&
      saved &&
      saved.phase !== 'invalid' &&
      compareToken === saved.token &&
      trustedPath(router, to) === saved.path
    ) {
      // This is only an intent. No library state changes before the route commits.
      intent = { token: saved.token, path: to.fullPath, navigation: to };
    }
  });
  const removeLeave = router.beforeEach(async (to, from) => {
    if (from.path === '/compare' && to.fullPath !== from.fullPath && leaving) return leaving();
  });
  const removeAfter = router.afterEach((to, from, failure) => {
    if (from.path === '/compare') closing = false;
    if (failure) {
      // A guard redirect to the library can be a duplicate of the current
      // location. Vue Router then keeps history state unchanged.
      if (
        notice &&
        isNavigationFailure(failure, NavigationFailureType.duplicated) &&
        to.redirectedFrom &&
        tripMissing(to.redirectedFrom.path) &&
        to.fullPath === router.currentRoute.value.fullPath &&
        to.path === '/library'
      ) {
        deliverNotice();
      }
      if (intent?.navigation === to) intent = undefined;
      return;
    }
    if (runningPath && runningPath !== to.fullPath) stop();
    if (to.path === '/compare' || to.path.startsWith('/viewer/')) {
      const token =
        to.path === '/compare'
          ? router.options.history.state.tgCompareToken
          : router.options.history.state.tgTripViewerToken;
      compareToken = typeof token === 'string' ? token : '';
      if (entry.value?.token !== compareToken) invalidate();
    } else {
      if (
        entry.value &&
        (trustedPath(router, to) !== entry.value.path ||
          (from.path !== '/compare' && !from.path.startsWith('/viewer/') && from.fullPath !== to.fullPath))
      )
        invalidate();
      if (from.path === '/compare' || from.path.startsWith('/viewer/')) compareToken = '';
    }
    const token = router.options.history.state.tgCompareNotice;
    if (notice && token === notice.token && to.path === '/library') {
      deliverNotice();
    }
  });
  async function enter(anchor: GridAnchor, groupBy: Entry['groupBy']) {
    const path = trustedPath(router, router.currentRoute.value);
    if (!path || lib.queryUnavailable || lib.snapshot || lib.count < 2 || lib.count > 4 || lib.pending)
      return;
    const position = router.options.history.state.position;
    const saved: Entry = {
      kind: 'compare',
      token: crypto.randomUUID(),
      path,
      filter: JSON.parse(JSON.stringify(lib.filter)),
      sort: { ...lib.sort },
      ids: [...lib.selected],
      focusId: lib.focusId,
      anchor,
      groupBy,
      pages: Math.max(1, Math.ceil(lib.items.length / 120)),
      epoch: app.catalogEpoch,
      createdAt: Date.now(),
      position: typeof position === 'number' ? position : undefined,
      dirty: false,
      phase: 'active',
    };
    entry.value = saved;
    try {
      const failure = await router.push({ path: '/compare', state: { tgCompareToken: saved.token } });
      if (failure && entry.value === saved) invalidate();
    } catch (error) {
      if (entry.value === saved) invalidate();
      throw error;
    }
  }
  async function enterViewer(anchor: GridAnchor, groupBy: Entry['groupBy'], assetId: string) {
    const path = trustedPath(router, router.currentRoute.value);
    if (!path?.startsWith('/trips/') || lib.queryUnavailable || lib.snapshot) return;
    const position = router.options.history.state.position;
    const saved: Entry = {
      kind: 'viewer',
      token: crypto.randomUUID(),
      path,
      filter: JSON.parse(JSON.stringify(lib.filter)),
      sort: { ...lib.sort },
      ids: [...lib.selected],
      focusId: assetId,
      anchor,
      groupBy,
      pages: Math.max(1, Math.ceil(lib.items.length / 120)),
      epoch: app.catalogEpoch,
      createdAt: Date.now(),
      position: typeof position === 'number' ? position : undefined,
      dirty: false,
      phase: 'active',
    };
    entry.value = saved;
    try {
      const failure = await router.push({
        path: `/viewer/${assetId}`,
        state: { tgTripViewerToken: saved.token },
      });
      if (failure && entry.value === saved) invalidate();
    } catch (error) {
      if (entry.value === saved) invalidate();
      throw error;
    }
  }
  function viewerContext() {
    return (
      entry.value?.kind === 'viewer' &&
      entry.value.phase !== 'invalid' &&
      router.options.history.state.tgTripViewerToken === entry.value.token
    );
  }
  async function closeViewer() {
    const saved = entry.value;
    if (!viewerContext() || !saved) return router.replace(fallback('照片入口已失效，已回到图库。'));
    if (tripMissing(saved.path)) return router.replace(fallback(REMOVED_TRIP));
    const history = router.options.history.state;
    if (
      saved.position !== undefined &&
      history.position === saved.position + 1 &&
      history.back === saved.path
    )
      router.back();
    else return router.replace({ path: saved.path, state: { tgTripViewerReturnToken: saved.token } });
  }
  function compareIds() {
    const saved = entry.value;
    const token = router.options.history.state.tgCompareToken;
    return saved && saved.kind === 'compare' && saved.phase !== 'invalid' && saved.token === token
      ? [...saved.ids]
      : [];
  }
  async function close() {
    if (closing) return;
    closing = true;
    try {
      const saved = entry.value;
      if (!saved || saved.phase === 'invalid' || compareToken !== saved.token) {
        return router.replace(fallback(LOST_CONTEXT));
      }
      if (tripMissing(saved.path)) return router.replace(fallback(REMOVED_TRIP));
      const history = router.options.history.state;
      if (
        saved.position !== undefined &&
        history.position === saved.position + 1 &&
        history.back === saved.path &&
        history.tgCompareToken === saved.token
      ) {
        router.back();
      } else {
        // Memory history and unprovable hash entries use one safe replacement.
        return router.replace({
          path: saved.path.split('?')[0]!,
          query: saved.path.includes('?') ? { showResults: '1' } : {},
          state: { tgCompareReturnToken: saved.token },
        });
      }
    } catch (error) {
      closing = false;
      throw error;
    }
  }
  function userInteraction() {
    if (restoring) {
      invalidate();
      stop();
    }
  }
  function initialize(view: LibraryView, force = false): Promise<void> {
    if (!force && runningPath === view.path && running) return running;
    stop();
    const seq = generation;
    const epoch = app.catalogEpoch;
    queryGeneration = lib.queryGeneration();
    const saved = entry.value;
    const restoringEntry =
      saved &&
      saved.phase !== 'invalid' &&
      intent?.token === saved.token &&
      intent.path === view.path &&
      saved.path === trustedPath(router, router.currentRoute.value)
        ? saved
        : null;
    restoring = !!restoringEntry;
    initializing.value = true; // Set synchronously, before MediaGrid can emit load-more.
    runningPath = view.path;
    if (restoringEntry) restoringEntry.phase = 'restoring';
    let key = queryKey(lib);
    const current = () =>
      generation === seq &&
      router.currentRoute.value.fullPath === view.path &&
      queryGeneration === lib.queryGeneration() &&
      key === queryKey(lib) &&
      (!restoringEntry || (entry.value === restoringEntry && restoringEntry.phase === 'restoring'));
    async function search(more = false) {
      if (!current()) return false;
      const request = lib.search(more);
      queryGeneration = lib.queryGeneration();
      await request;
      return current() && queryGeneration === lib.queryGeneration() && !lib.error;
    }
    running = (async () => {
      try {
        const route = router.currentRoute.value;
        if (route.params.id && app.tripsState !== 'ready') {
          try {
            await app.loadTrips();
          } catch {
            return;
          }
          if (!current()) return;
        }
        if (current() && tripMissing(route.path)) {
          await router.replace(fallback(REMOVED_TRIP));
          return;
        }
        if (!current()) return;
        if (!restoringEntry) {
          ownQueryChange = true;
          try {
            if (
              route.path === '/library' &&
              resetIntent &&
              (resetIntent.confirmed || router.options.history.state.tgCompareNotice === resetIntent.token)
            ) {
              lib.setFilter({});
              resetIntent = undefined;
            } else if (route.params.id && (!force || lib.filter.collectionId !== String(route.params.id)))
              lib.setFilter({ collectionId: String(route.params.id) });
            else if (lib.filter.collectionId && /^\/trips\/[^/]+$/.test(view.previousPath ?? ''))
              lib.setFilter({});
          } finally {
            ownQueryChange = false;
          }
          key = queryKey(lib);
          queryGeneration = lib.queryGeneration();
          await search();
          return;
        }
        const original = restoringEntry;
        const cached =
          !original.dirty &&
          original.epoch === app.catalogEpoch &&
          Date.now() - original.createdAt < CACHE_TTL &&
          !lib.queryUnavailable &&
          queryKey(lib) === JSON.stringify([original.filter, original.sort]);
        view.groupBy.value = original.groupBy;
        if (!cached) {
          ownQueryChange = true;
          try {
            lib.setFilter(JSON.parse(JSON.stringify(original.filter)));
            Object.assign(lib.sort, original.sort);
          } finally {
            ownQueryChange = false;
          }
          key = queryKey(lib);
          queryGeneration = lib.queryGeneration();
          if (!(await search())) return;
          const limit = Math.min(original.pages + 1, 4);
          for (let page = 1; page < limit && lib.cursor; page++) {
            if (!(await search(true))) return;
          }
        }
        if (!current()) return;
        const loaded = new Set(lib.items.map((asset) => asset.id));
        lib.selected = new Set(original.ids.filter((id) => loaded.has(id)));
        const anchor =
          [original.anchor.assetId, ...original.anchor.nearbyIds].find(
            (id): id is string => !!id && loaded.has(id),
          ) ?? lib.items[0]?.id;
        lib.focusId = loaded.has(original.focusId) ? original.focusId : '';
        lib.anchor = lib.focusId;
        await nextTick();
        if (!current()) return;
        const grid = view.grid();
        const focused =
          anchor && grid
            ? await grid.restoreAnchor(
                anchor,
                anchor === original.anchor.assetId ? original.anchor.offset : 0,
                current,
                lib.focusId,
              )
            : false;
        if (!current()) return;
        if (!focused) {
          lib.focusId = '';
          lib.anchor = '';
          view.heading()?.focus({ preventScroll: true });
        }
        if (
          original.ids.some((id) => !loaded.has(id)) ||
          (original.anchor.assetId && anchor !== original.anchor.assetId)
        ) {
          ElMessage.info(
            tr(
              lib.cursor
                ? '仅恢复已核实的已加载照片；其余位置或选区暂时无法确认，请继续浏览。'
                : '部分照片已不匹配当前结果，已回到可确认的位置。',
            ),
          );
        }
        original.phase = 'returned';
        if (epoch !== app.catalogEpoch) ElMessage.info(tr('资料已变化，部分位置可能需要刷新后核对。'));
        intent = undefined;
      } finally {
        if (seq === generation) {
          initializing.value = false;
          restoring = false;
          if (restoringEntry?.phase === 'restoring') restoringEntry.phase = 'active';
        }
      }
    })();
    return running;
  }
  return {
    initializing,
    initializationRevision,
    hasRestoreIntent(path: string) {
      return (
        !!entry.value &&
        entry.value.phase !== 'invalid' &&
        intent?.token === entry.value.token &&
        intent.path === path
      );
    },
    enter,
    enterViewer,
    viewerContext,
    closeViewer,
    compareIds,
    close,
    initialize,
    userInteraction,
    tripMissing,
    dirty() {
      if (entry.value) entry.value.dirty = true;
    },
    setLeaveGate(gate: (() => Promise<boolean>) | undefined) {
      leaving = gate;
    },
    dispose() {
      stop();
      scope.stop();
      removeResolve();
      removeLeave();
      removeAfter();
      owners.delete(router);
    },
  };
}
