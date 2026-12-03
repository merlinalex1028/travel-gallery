import { afterEach, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import MetadataDialog from '../components/metadata/MetadataDialog.vue';
import type { AssetMetadata, MetadataEntry } from '../services/contracts';
import { setLocale } from '../i18n';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('../services/api', () => ({ api: invoke, errorMessage: (e: Error) => e.message }));
const Dialog = defineComponent({
  props: ['modelValue'],
  template:
    '<section v-if="modelValue" role="dialog"><slot /><footer><slot name="footer" /></footer></section>',
});
const options = { global: { stubs: { ElDialog: Dialog } } };
const asset = { id: 'photo', filename: 'own.jpg' };
const entry = (tag: string, value: MetadataEntry['value']): MetadataEntry => ({
  key: `XMP:XMP-dc:${tag}`,
  tag,
  group: 'XMP',
  location: 'XMP:XMP-dc',
  tagId: tag,
  label: tag,
  value,
  displayValue: value,
  dataType: null,
  rawValue: null,
});
function result(id = 'photo', entries = [entry('Title', 'own metadata')]): AssetMetadata {
  return {
    assetId: id,
    parserVersion: '13.64',
    readAt: 1796256000000,
    fromCache: false,
    stale: false,
    documents: [
      {
        kind: 'embedded',
        relativePath: 'own.jpg',
        format: 'jpg',
        shared: false,
        status: 'available',
        entries,
        issues: [],
      },
    ],
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}
afterEach(() => {
  invoke.mockReset();
  setLocale('zh-CN');
});

it('cancels closed/switched requests and discards late metadata from a previous photo', async () => {
  const one = deferred<AssetMetadata>();
  const two = deferred<AssetMetadata>();
  invoke.mockImplementation((command, request) => {
    if (command === 'cancel_asset_metadata') return Promise.resolve({ cancelled: true });
    return request.assetId === 'photo' ? one.promise : two.promise;
  });
  const wrapper = mount(MetadataDialog, { ...options, props: { asset } });
  const first = invoke.mock.calls[0]![1];
  await wrapper.setProps({ asset: { id: 'two', filename: 'two.jpg' } });
  expect(invoke).toHaveBeenCalledWith('cancel_asset_metadata', { requestId: first.requestId });
  two.resolve(result('two', [entry('Title', 'second photo')]));
  await flushPromises();
  expect(wrapper.text()).toContain('second photo');
  one.resolve(result('photo', [entry('Title', 'late first photo')]));
  await flushPromises();
  expect(wrapper.text()).not.toContain('late first photo');
  await wrapper.setProps({ asset: null });
  expect(invoke.mock.calls.filter(([command]) => command === 'cancel_asset_metadata')).toHaveLength(2);
  wrapper.unmount();
});

it('searches full values, preserves structured text and copies every source field across pages', async () => {
  const long = 'own '.repeat(100) + 'find-at-the-end';
  const entries = [
    entry('Text', long),
    entry('Languages', { 'x-default': '<script>unsafe()</script>', 'en-US': 'Morning' }),
    ...Array.from({ length: 103 }, (_, i) => entry(`Extra${i}`, `value ${i}`)),
  ];
  invoke.mockResolvedValue(result('photo', entries));
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const wrapper = mount(MetadataDialog, { ...options, props: { asset } });
  await flushPromises();
  expect(wrapper.findAll('.metadata-field')).toHaveLength(100);
  expect(wrapper.find('script').exists()).toBe(false);
  expect(wrapper.text()).toContain('<script>unsafe()</script>');
  await wrapper.get('[aria-label="搜索元数据"]').setValue('find-at-the-end');
  expect(wrapper.findAll('.metadata-field')).toHaveLength(1);
  expect(wrapper.text()).toContain(long);
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '复制当前来源全部字段')!
    .trigger('click');
  await flushPromises();
  const copied = JSON.parse(writeText.mock.calls[0]![0] as string);
  expect(copied.entries).toHaveLength(105);
  expect(copied.entries.at(-1).tag).toBe('Extra102');
  await wrapper.get('[aria-label="字段分组"]').setValue('EXIF');
  expect(wrapper.text()).toContain('没有匹配的字段');
  wrapper.unmount();
});

it('separates sources and shows partial/offline states without changing review records', async () => {
  const data = result();
  data.fromCache = true;
  data.stale = true;
  data.documents.push({
    kind: 'sidecar',
    relativePath: 'own.xmp',
    format: 'xmp',
    shared: true,
    status: 'partial',
    entries: [entry('Rating', '5')],
    issues: ['附属文件超过 32 MiB，未完整读取'],
  });
  invoke.mockResolvedValue(data);
  const wrapper = mount(MetadataDialog, { ...options, props: { asset } });
  await flushPromises();
  expect(wrapper.text()).toContain('来源不可访问，显示上次读取内容');
  await wrapper.get('[aria-label="信息来源"]').setValue('1');
  expect(wrapper.text()).toContain('部分读取');
  expect(wrapper.text()).toContain('附属文件超过 32 MiB');
  setLocale('en-US');
  await flushPromises();
  expect(wrapper.text()).toContain('Sidecar exceeds 32 MiB; not fully read');
  expect(wrapper.text()).toContain('Rating');
  expect(
    invoke.mock.calls.every(([name]) => ['get_asset_metadata', 'cancel_asset_metadata'].includes(name)),
  ).toBe(true);
  wrapper.unmount();
});

it('loads only when opened and explicitly refreshes after a failed read', async () => {
  invoke.mockImplementation((name) =>
    name === 'get_asset_metadata'
      ? Promise.reject(new Error('own failure'))
      : Promise.resolve({ cancelled: true }),
  );
  const wrapper = mount(MetadataDialog, { ...options, props: { asset: null } });
  expect(invoke).not.toHaveBeenCalled();
  await wrapper.setProps({ asset });
  await flushPromises();
  expect(wrapper.text()).toContain('own failure');
  invoke.mockResolvedValue(result());
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '刷新')!
    .trigger('click');
  await flushPromises();
  expect(invoke).toHaveBeenLastCalledWith('get_asset_metadata', expect.objectContaining({ refresh: true }));
  expect(wrapper.text()).not.toContain('own failure');
  setLocale('en-US');
  await flushPromises();
  expect(wrapper.text()).toContain('Information source');
  wrapper.unmount();
});
