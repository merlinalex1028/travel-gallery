import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import OfflinePhotoMap from '../components/OfflinePhotoMap.vue';
const fake = vi.hoisted(() => ({
  map: undefined as any,
  markers: [] as HTMLButtonElement[],
  expand: vi.fn(),
}));
vi.mock('maplibre-gl', () => ({
  addProtocol: vi.fn(),
  NavigationControl: class {},
  Map: class {
    events: Record<string, Function> = {};
    features: any[] = [];
    source = { setData: vi.fn().mockResolvedValue(undefined), getClusterExpansionZoom: fake.expand };
    jumpTo = vi.fn();
    fitBounds = vi.fn();
    easeTo = vi.fn();
    remove = vi.fn();
    triggerRepaint = vi.fn();
    constructor() {
      fake.map = this;
    }
    on(event: string, fn: Function) {
      this.events[event] = fn;
    }
    addControl() {}
    getSource() {
      return this.source;
    }
    getLayer() {
      return true;
    }
    setPaintProperty() {}
    setLayoutProperty() {}
    querySourceFeatures() {
      return this.features;
    }
    getCenter() {
      return { lng: 120, lat: 30 };
    }
    getZoom() {
      return 5;
    }
    getBearing() {
      return 10;
    }
    getPitch() {
      return 20;
    }
  },
  Marker: class {
    constructor({ element }: { element: HTMLButtonElement }) {
      fake.markers.push(element);
    }
    setLngLat() {
      return this;
    }
    addTo() {
      return this;
    }
    remove() {}
  },
}));
let wrapper: VueWrapper;
const point = { lat: 35.123, lon: 139.456, count: 2, assetId: 'representative' };
beforeEach(() => {
  setActivePinia(createPinia());
  fake.markers = [];
  fake.expand.mockReset();
});
afterEach(() => wrapper?.unmount());
async function setup(props: Record<string, unknown> = {}) {
  wrapper = mount(OfflinePhotoMap, { props: { points: [point], ...props } as any });
  await flushPromises();
  fake.map.events.load();
  return fake.map;
}
function marker(cluster = false) {
  fake.map.features = [
    {
      geometry: { type: 'Point', coordinates: [139.4, 35.1] },
      properties: cluster ? { cluster: true, cluster_id: 5, photo_count: 2 } : { ...point, id: 0 },
    },
  ];
  fake.map.events.idle();
  return fake.markers.at(-1)!;
}
it('uses original aggregate coordinates rather than quantized geometry or representative ID', async () => {
  await setup();
  marker().click();
  expect(wrapper.emitted('select')?.[0]).toEqual([point]);
});
it('preserves the camera on date-driven source changes and restores an explicit camera', async () => {
  const camera = { center: [12, 34], zoom: 4, bearing: 10, pitch: 20 };
  const map = await setup({ camera });
  expect(map.jumpTo).toHaveBeenCalledWith(camera);
  await wrapper.setProps({ points: [{ ...point, lat: 50 }] });
  await flushPromises();
  expect(map.jumpTo).toHaveBeenCalledTimes(1);
  expect(map.fitBounds).not.toHaveBeenCalled();
  map.events.moveend();
  expect(wrapper.emitted('camera')?.[0]).toEqual([{ center: [120, 30], zoom: 5, bearing: 10, pitch: 20 }]);
  await wrapper.setProps({ fitRevision: 1 });
  expect(map.jumpTo).toHaveBeenCalledTimes(2);
});
it.each(['data', 'gesture', 'unmount'])('cancels late cluster expansion after %s', async (action) => {
  const map = await setup();
  let finish!: (zoom: number) => void;
  fake.expand.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  marker(true).click();
  if (action === 'data') await wrapper.setProps({ points: [] });
  if (action === 'gesture') map.events.movestart({ originalEvent: {} });
  if (action === 'unmount') wrapper.unmount();
  finish(8);
  await flushPromises();
  expect(map.easeTo).not.toHaveBeenCalled();
});
it('fits only once on initial loading, including an empty initial day', async () => {
  const map = await setup({ loading: true, points: [] });
  expect(wrapper.emitted('camera')?.[0]).toEqual([{ center: [120, 30], zoom: 5, bearing: 10, pitch: 20 }]);
  await wrapper.setProps({ loading: false });
  await flushPromises();
  await wrapper.setProps({ points: [point] });
  await flushPromises();
  expect(map.jumpTo).not.toHaveBeenCalled();
  await wrapper.setProps({ fitRevision: 1 });
  expect(map.jumpTo).toHaveBeenCalledTimes(1);
});
it('keeps the map fallback visible when resources fail', async () => {
  const map = await setup();
  map.events.error();
  await flushPromises();
  expect(wrapper.get('[role="alert"]').text()).toContain('坐标列表');
});
