import { shallowRef, watch } from 'vue';
import { api, errorMessage } from '../../services/api';
import type { AssetMetadata } from '../../services/contracts';

export function usePhotoMetadata(assetId: () => string | undefined) {
  const data = shallowRef<AssetMetadata | null>(null);
  const loading = shallowRef(false);
  const error = shallowRef('');
  const refreshRevision = shallowRef(0);
  watch(
    () => [assetId(), refreshRevision.value] as const,
    async ([id, revision], previous, cleanup) => {
      data.value = null;
      error.value = '';
      loading.value = !!id;
      if (!id) return;
      let stale = false;
      const requestId = crypto.randomUUID();
      cleanup(() => {
        stale = true;
        void api('cancel_asset_metadata', { requestId }).catch(() => undefined);
      });
      try {
        const result = await api('get_asset_metadata', {
          assetId: id,
          requestId,
          refresh: previous?.[0] === id && revision !== previous?.[1],
        });
        if (!stale && result.assetId === id) data.value = result;
      } catch (cause) {
        if (!stale) error.value = errorMessage(cause);
      } finally {
        if (!stale) loading.value = false;
      }
    },
    { immediate: true },
  );
  return { data, loading, error, refresh: () => refreshRevision.value++ };
}
