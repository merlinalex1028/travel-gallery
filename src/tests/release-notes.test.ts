// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { ElDialog } from 'element-plus';
import { renderReleaseNotes } from '../services/release-notes';
import { setLocale } from '../i18n';
import ReleaseNotesDialog from '../components/ReleaseNotesDialog.vue';

const wrappers: ReturnType<typeof mount>[] = [];
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount());
  setLocale('zh-CN');
});

function documentFor(notes: string) {
  const element = document.createElement('article');
  element.innerHTML = renderReleaseNotes(notes);
  return element;
}

it('renders release document structure, tables, nested lists and escaped code', () => {
  const element = documentFor(`# Travel Gallery v0.1.2

## 简体中文

### 修复

- **更新说明**支持 *格式*
  - 保留 \`LIVE\` 标识

1. 检查更新
2. 阅读说明

> 原始媒体保持不变。

\`\`\`html
<script>example()</script>
\`\`\`

| Platform | Status |
| --- | --- |
| macOS | Ready |

---

## English

Plain text remains readable.`);
  expect(element.querySelector('h1')?.textContent).toBe('Travel Gallery v0.1.2');
  expect([...element.querySelectorAll('h2')].map((heading) => heading.textContent)).toEqual([
    '简体中文',
    'English',
  ]);
  expect(element.querySelector('li strong')?.textContent).toBe('更新说明');
  expect(element.querySelector('li em')?.textContent).toBe('格式');
  expect(element.querySelector('li ul li code')?.textContent).toBe('LIVE');
  expect(element.querySelectorAll('ol > li')).toHaveLength(2);
  expect(element.querySelector('blockquote')?.textContent).toContain('原始媒体保持不变。');
  expect(element.querySelector('pre code')?.textContent).toBe('<script>example()</script>\n');
  expect(element.querySelector('script')).toBeNull();
  expect(element.querySelector('tbody td')?.textContent).toBe('macOS');
  expect(element.querySelector('hr')).not.toBeNull();
  expect(element.textContent).toContain('Plain text remains readable.');
});

it('removes executable HTML, event handlers, styles, embedded resources and DOM-clobbering attributes', () => {
  const element = documentFor(`# Safe heading

<script>alert(1)</script>
<style>body { display: none }</style>
<iframe src="https://example.com/frame"></iframe>
<video src="https://example.com/video" autoplay></video>
<svg onload="alert(1)"></svg>
<img src="https://example.com/pixel" onerror="alert(1)">
![Tracking image](https://example.com/pixel)
<p id="app" name="location" onclick="alert(1)" style="color:red" data-action="install">Readable text</p>`);
  expect(element.querySelector('h1')?.textContent).toBe('Safe heading');
  expect(element.querySelector('script, style, iframe, img, video, audio, svg, object, embed')).toBeNull();
  expect(element.querySelector('[id], [name], [onclick], [onload], [style], [data-action]')).toBeNull();
  expect(element.textContent).toContain('Readable text');
});

it('keeps HTTPS links isolated from the app and removes unsafe or local navigation targets', () => {
  const element = documentFor(`[Release](https://example.com/release "Version details")

<a href="javascript:alert(1)">JavaScript</a>
<a href="java&#x73;cript:alert(1)">Encoded JavaScript</a>
<a href="data:text/html,unsafe">Data</a>
<a href="file:///private/catalog">File</a>
<a href="tauri://localhost">Native</a>
<a href="//example.com">Protocol relative</a>
<a href="/settings">App path</a>`);
  const links = element.querySelectorAll('a[href]');
  expect(links).toHaveLength(1);
  expect(links[0]?.getAttribute('href')).toBe('https://example.com/release');
  expect(links[0]?.getAttribute('title')).toBe('Version details');
  expect(links[0]?.getAttribute('target')).toBe('_blank');
  expect(links[0]?.getAttribute('rel')).toBe('noopener noreferrer');
  expect(element.textContent).toContain('Encoded JavaScript');
});

it.each(['footer', 'header', 'Escape'])('closes the real teleported dialog using %s', async (action) => {
  const wrapper = mount(ReleaseNotesDialog, {
    props: {
      modelValue: true,
      version: '0.1.2',
      notes: '# Release\n\n- **Readable** notes',
      'onUpdate:modelValue': (value) => void wrapper.setProps({ modelValue: value }),
    },
    global: { components: { ElDialog }, stubs: { transition: false } },
  });
  wrappers.push(wrapper);
  await flushPromises();
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog).not.toBeNull();
  expect(dialog.textContent).toContain('更新说明 · v0.1.2');
  expect(dialog.querySelector('li strong')?.textContent).toBe('Readable');
  expect(wrapper.find('.release-notes').exists()).toBe(false);
  if (action === 'Escape') {
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  } else {
    dialog
      .querySelector<HTMLButtonElement>(
        action === 'footer' ? '.el-dialog__footer button' : '.el-dialog__headerbtn',
      )!
      .click();
  }
  await vi.waitFor(() => {
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false]);
    expect(wrapper.props('modelValue')).toBe(false);
  });
});

it('localizes dialog controls without translating the release document', async () => {
  setLocale('en-US');
  const wrapper = mount(ReleaseNotesDialog, {
    props: { modelValue: true, version: '0.1.2', notes: '# 简体中文\n\n## English' },
    global: { components: { ElDialog } },
  });
  wrappers.push(wrapper);
  await flushPromises();
  const dialog = document.body.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain('Release notes · v0.1.2');
  expect(dialog.querySelector('.el-dialog__footer button')?.textContent).toBe('Close');
  expect(dialog.querySelector('h1')?.textContent).toBe('简体中文');
  expect(dialog.querySelector('h2')?.textContent).toBe('English');
});
