# 更新日志 / Changelog

面向使用者记录重要变更；每个版本提供简体中文与 English，最新版本在前。历史条目根据对应 tag 的提交和发布记录整理，原有 tag 与附件保持原样。

Notable changes for users, in Simplified Chinese and English, newest first. Historical entries are reconstructed from tagged commits and release records; existing tags and assets remain unchanged.

## [Unreleased]

## [0.1.2] - 2026-12-01

### 简体中文

#### 变更

- 图库顶部保留「全部 / 照片」，移除独立的「视频」快捷分类。Live Photos 的配对、合并卡片、`LIVE` 标识与配套 MOV 动态预览继续可用。
- 同步中英文使用说明及官网演示截图。

#### 发布说明

- 新增受 Git 管理的双语 `CHANGELOG.md`；发版前检查对应版本、日期及两种语言的内容，缺失或不完整时停止发布。
- GitHub Release 正文和应用更新提示使用该版本的双语说明；附带 `CHANGELOG.md`、与正文一致的 `RELEASE-NOTES.md`，两份文件均纳入 SHA-256 清单。
- 重试可变 Release 时同步正文与附件；已发布的不可变 Release 不覆盖，修订须使用新版本 tag。

#### 升级与兼容性

- 相比 v0.1.1，本版不新增资料库迁移；沿用现有目录、索引、标签、评分与旅行记录，原始媒体仍留在原处。
- 安装前保存编辑、完成或取消后台任务，并分别备份资料库和原始媒体。平台安装包、签名情况及校验步骤见本版本 Release 正文。

#### 已知限制

- 本次仅移除图库的「视频」快捷分类；视频索引、高级筛选及既有视频处理能力仍保留。
- Live Photos 动态预览需要已确认配对与本机 MOV 解码支持；候选须先确认。它是配套视频预览，不包含 Apple 原生 Live Photo 的按压与过渡效果。
- 新版安装包通过发行流水线验证；本次界面调整已检查浏览器浅色与深色显示，未新增本机原生导入验收。Windows / macOS 的真实安装体验仍受系统策略和解码环境影响。

### English

#### Changed

- The library toolbar now offers All / Photos and removes the standalone Video quick tab. Live Photo pairing, merged cards, the `LIVE` badge and companion MOV playback remain available.
- Updated the Chinese and English guidance and the website's demo screenshot.

#### Release notes

- Added a versioned bilingual `CHANGELOG.md`. Release preflight checks the matching version, date and both languages, stopping on missing or incomplete entries.
- GitHub Release bodies and in-app update notes use the version's bilingual notes. Releases include `CHANGELOG.md` and a `RELEASE-NOTES.md` matching the body; both are covered by the SHA-256 manifest.
- Retries update the body and assets of mutable releases. Published immutable releases cannot be overwritten; revisions require a new version tag.

#### Upgrade and compatibility

- This release adds no catalog migration compared with v0.1.1. Existing sources, indexes, tags, ratings and trip records are preserved; original media stay in place.
- Save edits, finish or cancel background tasks, and back up the catalog and original media separately before installing. See this Release's body for installers, signing status and checksum instructions.

#### Known limitations

- Only the library's Video quick tab is removed. Video indexing, advanced filters and existing video processing remain available.
- Live Photo motion needs a confirmed pair and local MOV decoding support. Candidates need confirmation first. This previews the companion clip without Apple's native press-and-transition effects.
- Installers are validated by the release pipeline. This UI change was checked in light and dark browser themes, without an additional local native import acceptance run. Actual Windows / macOS installation behavior still depends on system policies and decoding support.

**完整差异 / Full comparison**: [v0.1.1...v0.1.2](https://github.com/merlinalex1028/travel-gallery/compare/v0.1.1...v0.1.2)

## [0.1.1] - 2026-11-27

### 简体中文

#### 新增与修复

- 新增应用与官网中英切换；官网提供独立的中英文安装及完整使用指南。
- 复制导出的预演路径统一使用 `/`，明确跨平台显示方式。
- 修正 Rust 验证中的平台文件系统语义，保持 Windows 与 macOS 检查一致。

#### 升级与已知限制

- 应用内更新沿用 v0.1.0 的正式版渠道及签名验证；不重置资料库，不修改原始媒体。
- 用户文件名、标签、备注和旅行名不翻译；原生诊断、系统授权窗口及旧版发布说明可能保留来源语言。
- 历史发布说明仅列出简短安装和签名信息；完整双语 Release 正文与 changelog 附件从 v0.1.2 开始提供。

### English

#### Added and fixed

- Added Chinese / English switching in the app and website, with standalone bilingual installation instructions and user guides.
- Standardized copy-export preview paths on `/` across platforms.
- Corrected platform filesystem semantics in Rust verification for Windows and macOS.

#### Upgrade and known limitations

- In-app updates keep v0.1.0's stable channel and signature verification, preserving the catalog and original media.
- User filenames, tags, notes and trip names are not translated. Native diagnostics, system permission dialogs and older release notes may retain their source language.
- Historical Release bodies contain brief installation and signing information. Complete bilingual Release bodies and changelog assets begin with v0.1.2.

**完整差异 / Full comparison**: [v0.1.0...v0.1.1](https://github.com/merlinalex1028/travel-gallery/compare/v0.1.0...v0.1.1)

## [0.1.0] - 2026-11-26

### 简体中文

#### 新增与修复

- 首个正式版本，提供本地图库、挑片、重复与相似分组、旅行相册、时间轴、离线足迹和复制导出。
- 新增可选的应用内更新检查、签名验证、下载与确认后安装重启；自动检查默认关闭。
- Live Photos 在大图预览中使用小型 `LIVE` 悬停标识播放已确认的配套 MOV。
- 发布独立静态官网，提供产品介绍和 macOS / Windows 下载入口。

#### 升级与已知限制

- 支持 macOS Apple Silicon（macOS 13+）和 Windows x64（Windows 10 / 11）；不提供 Linux 或 Intel Mac 安装包。
- macOS 使用 ad-hoc 完整性签名、未公证；Windows 未做 Authenticode 签名。应用内更新签名不替代系统发布者签名。
- 核心浏览与整理离线运行；可选更新会连接 GitHub。本地 AI 与闭眼提示默认关闭，需要自行导入独立模型包。

### English

#### Added and fixed

- First stable release with a local library, culling, duplicate and similarity groups, trips, timelines, offline photo maps and copy exports.
- Added optional update checks, signature verification, downloads and confirmed installation with restart. Automatic checks are off by default.
- A compact `LIVE` hover badge in the viewer plays confirmed companion MOV clips.
- Published an independent static website with product information and macOS / Windows downloads.

#### Upgrade and known limitations

- Supports macOS Apple Silicon (macOS 13+) and Windows x64 (Windows 10 / 11). Linux and Intel Mac installers are not provided.
- macOS uses ad-hoc integrity signing without notarization; Windows has no Authenticode signature. Updater signing does not replace system publisher signing.
- Core browsing and organization work offline; optional updates connect to GitHub. Local AI and closed-eye hints are off by default and require separately imported model packages.

[Unreleased]: https://github.com/merlinalex1028/travel-gallery/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/merlinalex1028/travel-gallery/releases/tag/v0.1.2
[0.1.1]: https://github.com/merlinalex1028/travel-gallery/releases/tag/v0.1.1
[0.1.0]: https://github.com/merlinalex1028/travel-gallery/releases/tag/v0.1.0
