# 更新日志 / Changelog

记录 App 的重要功能变化、修复及影响使用的兼容性与已知问题；每个版本提供简体中文与 English，最新版本在前。

Notable app features, changes, fixes, and compatibility or known issues that affect users, in Simplified Chinese and English, newest first.

## [Unreleased]

## [0.1.3] - 2026-12-01

### 简体中文

#### 修复

- 应用内更新说明在独立弹窗中渲染 Markdown 标题、列表、强调和代码，不再在设置页内显示原始 Markdown 正文。

### English

#### Fixed

- In-app release notes now render Markdown headings, lists, emphasis and code in a separate dialog instead of showing raw Markdown inline in Settings.

**完整差异 / Full comparison**: [v0.1.2...v0.1.3](https://github.com/merlinalex1028/travel-gallery/compare/v0.1.2...v0.1.3)

## [0.1.2] - 2026-12-01

### 简体中文

#### 变更

- 图库顶部保留「全部 / 照片」，移除独立的「视频」快捷分类。Live Photos 的配对、合并卡片、`LIVE` 标识与配套 MOV 动态预览继续可用。

#### 升级与兼容性

- 相比 v0.1.1，本版不新增资料库迁移；沿用现有目录、索引、标签、评分与旅行记录，原始媒体仍留在原处。

#### 已知限制

- Live Photos 动态预览需要已确认配对与本机 MOV 解码支持；候选须先确认。它是配套视频预览，不包含 Apple 原生 Live Photo 的按压与过渡效果。

### English

#### Changed

- The library toolbar now offers All / Photos and removes the standalone Video quick tab. Live Photo pairing, merged cards, the `LIVE` badge and companion MOV playback remain available.

#### Upgrade and compatibility

- This release adds no catalog migration compared with v0.1.1. Existing sources, indexes, tags, ratings and trip records are preserved; original media stay in place.

#### Known limitations

- Live Photo motion needs a confirmed pair and local MOV decoding support. Candidates need confirmation first. This previews the companion clip without Apple's native press-and-transition effects.

**完整差异 / Full comparison**: [v0.1.1...v0.1.2](https://github.com/merlinalex1028/travel-gallery/compare/v0.1.1...v0.1.2)

## [0.1.1] - 2026-11-27

### 简体中文

#### 新增与修复

- 新增应用中英切换。
- 复制导出的预演路径统一使用 `/`，明确跨平台显示方式。

#### 升级与已知限制

- 应用内更新沿用 v0.1.0 的正式版渠道及签名验证；不重置资料库，不修改原始媒体。
- 用户文件名、标签、备注和旅行名不翻译；原生诊断、系统授权窗口及旧版发布说明可能保留来源语言。

### English

#### Added and fixed

- Added Chinese / English switching in the app.
- Standardized copy-export preview paths on `/` across platforms.

#### Upgrade and known limitations

- In-app updates keep v0.1.0's stable channel and signature verification, preserving the catalog and original media.
- User filenames, tags, notes and trip names are not translated. Native diagnostics, system permission dialogs and older release notes may retain their source language.

**完整差异 / Full comparison**: [v0.1.0...v0.1.1](https://github.com/merlinalex1028/travel-gallery/compare/v0.1.0...v0.1.1)

## [0.1.0] - 2026-11-26

### 简体中文

#### 新增与修复

- 首个正式版本，提供本地图库、挑片、重复与相似分组、旅行相册、时间轴、离线足迹和复制导出。
- 新增可选的应用内更新检查、签名验证、下载与确认后安装重启；自动检查默认关闭。
- Live Photos 在大图预览中使用小型 `LIVE` 悬停标识播放已确认的配套 MOV。

#### 升级与已知限制

- 支持 macOS Apple Silicon（macOS 13+）和 Windows x64（Windows 10 / 11）；不提供 Linux 或 Intel Mac 安装包。
- 核心浏览与整理离线运行；可选更新会连接 GitHub。本地 AI 与闭眼提示默认关闭，需要自行导入独立模型包。

### English

#### Added and fixed

- First stable release with a local library, culling, duplicate and similarity groups, trips, timelines, offline photo maps and copy exports.
- Added optional update checks, signature verification, downloads and confirmed installation with restart. Automatic checks are off by default.
- A compact `LIVE` hover badge in the viewer plays confirmed companion MOV clips.

#### Upgrade and known limitations

- Supports macOS Apple Silicon (macOS 13+) and Windows x64 (Windows 10 / 11). Linux and Intel Mac installers are not provided.
- Core browsing and organization work offline; optional updates connect to GitHub. Local AI and closed-eye hints are off by default and require separately imported model packages.

[Unreleased]: https://github.com/merlinalex1028/travel-gallery/compare/v0.1.3...HEAD
[0.1.3]: https://github.com/merlinalex1028/travel-gallery/releases/tag/v0.1.3
[0.1.2]: https://github.com/merlinalex1028/travel-gallery/releases/tag/v0.1.2
[0.1.1]: https://github.com/merlinalex1028/travel-gallery/releases/tag/v0.1.1
[0.1.0]: https://github.com/merlinalex1028/travel-gallery/releases/tag/v0.1.0
