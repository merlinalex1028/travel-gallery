# 自动发布桌面安装包

[GitHub Actions 工作流](../.github/workflows/release.yml)在推送 `vMAJOR.MINOR.PATCH` 标签时构建 macOS arm64 DMG 和 Windows x64 NSIS 安装程序，也支持 GitHub Release 的 `published` 事件和手动输入已有标签。

## 默认无需系统签名凭据

当前默认 `RELEASE_SIGNING=unsigned`：

- macOS App 使用 ad-hoc 完整性签名，不包含 Developer ID 身份，不提交 Apple 公证。
- Windows 安装程序不做 Authenticode 签名，继续包含离线 WebView2 安装器。
- 两端安装包验证完成后一起上传，并附构建版本、源码 commit 和 `SHA256SUMS.txt`。Release 说明与 JSON 构建记录明确标注签名状态。
- macOS Gatekeeper 和 Windows SmartScreen 可能要求手动确认，详见 [README 安装说明](../README.md#安装与首次启动)。

无需 Apple Developer 或 Windows 代码签名身份，但**必须配置下文的免费更新签名 Secret**。仓库变量 `RELEASE_SIGNING` 未设置或设置为 `unsigned` 即为上述系统签名模式。签名 job 使用 `release-signing` Environment；可在 Settings → Environments 管理标签权限。无需人工审批时不要为该 Environment 添加 required reviewers。

## 应用内更新签名（必需，免费）

应用使用 [Tauri 官方更新插件](https://v2.tauri.app/plugin/updater/)，内置公钥位于 `src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey`。更新包签名完全免费，不需要 Apple Developer；它只证明附件完整性和来源，不替代系统代码签名或公证。

在 `release-signing` Environment 或仓库 Actions Secrets 中配置：

| Secret                               | 内容                                                                        |
| ------------------------------------ | --------------------------------------------------------------------------- |
| `TAURI_SIGNING_PRIVATE_KEY`          | 与仓库内置公钥匹配的 Tauri 私钥文件内容（不要填 runner 无法访问的本机路径） |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 私钥密码；无密码时留空                                                      |

私钥保存在仓库外，切勿提交到 Git、日志或 Release。维护者必须离线备份同一私钥；丢失后无法向信任旧公钥的已安装客户端继续签发更新。不要为重试重新生成密钥。首次发布前配置 Secret，缺失时工作流会在构建前失败；密钥不匹配或签名、版本校验失败时不发布。

为独立维护的 fork 初始化**自己的**密钥时，在仓库外选择安全路径执行（不要覆盖已有生产密钥）：

```sh
pnpm tauri signer generate --ci -w /secure/location/travel-gallery.key
```

将 `.pub` 文件内容写入 `plugins.updater.pubkey`，同时修改该配置的 GitHub 更新端点、`scripts/release.mjs` 中的仓库下载 URL 以及 `src-tauri/src/updater.rs` 中的来源限制。将私钥内容及密码存入 Secrets。发布 CI 的临时 bundle 配置启用 `createUpdaterArtifacts`；日常本地打包不强制生成更新附件，不要求私钥。

macOS 更新附件是 `.app.tar.gz`（DMG 继续用于首次安装）；Windows 直接复用 NSIS `.exe`。两平台同时生成 `.sig`，发布脚本在收集与发布前分别验证 Minisign 的附件签名、可信注释及签名绑定的版本，并生成 `latest.json` 和校验值。客户端再次验证签名和绑定版本后才允许安装，前端不接受任意下载 URL、安装路径或公钥。

客户端通过 `releases/latest/download/latest.json` 跟随**正式版本**，不自动获取 prerelease。尚无正式更新清单时会提示检查失败；预发布包可以手动下载，不要将旧版缺少清单误报为「已是最新版」。包含此功能之前的客户端需先手动升级一次。更新安装在独占资料库维护锁内进行，若仍有运行、排队、暂停任务或资料库操作则拒绝安装；不会重置正式资料库。macOS 需从可写的已安装 App 启动；Windows 使用插件默认的 passive 安装模式并重新打开应用，系统可能要求授权。

## 发布和重试

### 每版双语 changelog

根目录 [`CHANGELOG.md`](../CHANGELOG.md)是版本说明的唯一内容来源。每次发版先在同一提交中新增 `## [版本号] - YYYY-MM-DD` 条目，版本号不带 `v`，支持预发布后缀；日期使用该次计划发布的日期。保留 `## [Unreleased]` 供日常积累，不能拿未发布内容替代指定版本。

条目必须依次提供 `### 简体中文` 和 `### English`，每种语言至少有一条具体的 App 变更。面向使用者按适用情况记录 Added / Changed / Deprecated / Removed / Fixed / Security；只在影响使用时补充升级兼容性、已知问题或限制。涉及破坏性变化、数据库迁移、数据备份与回退、平台支持变更时必须明确写出；没有相关变化时不必添加空分类或重复通用限制。

`CHANGELOG.md` 不记录 Git 管理、发布自动化、附件生成、开发约束、测试或验收过程、官网及文档维护。这些内容保留在本指南或被忽略的内部记录中，不能作为 App 功能变化写进 Release 或应用更新提示。必要的安装、签名及校验信息由 Release 的独立安装段落说明。不要粘贴原始 Git 日志，不把待办、推测或未验证能力当作已实现。历史 App 变更根据对应 tag 和 Release 记录补记，不移动旧 tag，也不伪造历史验证结果。

本地创建 tag 前检查：

```sh
RELEASE_TAG=v0.1.5 node scripts/release.mjs check-changelog
RELEASE_TAG=v0.1.5 node scripts/release.mjs check-version
node --test scripts/tests/release.test.mjs scripts/tests/media-tools-build.test.mjs
```

`resolve` 在启动两个平台构建前读取 **tag 对应提交** 的 changelog，拒绝缺失或重复版本、错误日期、缺失/空白语言段以及 TODO / TBD 等占位内容。发布阶段再次验证；只发布精确版本的内容，不包含 `Unreleased` 或其他版本。

发布脚本将条目与本次实际签名模式、正式/预发布渠道、平台要求、升级与备份说明、SHA-256 校验步骤及源码提交组成中英双语 `RELEASE-NOTES.md`，以 `--notes-file` 写入 GitHub Release 正文，同时写入应用更新清单的 `notes`。附件另含 tag 中的完整 `CHANGELOG.md`；两份 Markdown 都纳入 `SHA256SUMS.txt`。不要在网页上另写一份与已提交内容不同的正文。

可变 Release 重试会更新正文与说明附件；不可变 Release 仍拒绝重建或覆盖附件，构建修正须发布新版本。两个平台和校验全部成功前只保留草稿；构建失败不宣称 Release 成功，也不将旧附件当作新版本。Release 发布成功后须确认说明、附件、下载链接及官网版本入口均对应本次 tag。

已发布版本的文字勘误先提交到 `CHANGELOG.md`，保持 tag、安装包、更新包、签名和平台构建记录不变。对于可变 Release，同步正文、`CHANGELOG.md`、`RELEASE-NOTES.md`、`latest.json.notes`，仅重算变更说明文件和更新清单的 SHA-256；核对其余附件哈希未变，并将版本记录链接指向勘误提交。更新前后读取远端状态，防止覆盖并发改动。GitHub 允许编辑不可变 Release 的正文，但不允许替换附件；此时正文与历史附件可能不同，必须说明实际范围，不宣称已同步附件或应用更新提示，也不通过移动 tag 或重发安装包修正文案。参见 [GitHub Release 编辑规则](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository#editing-a-release)。

### 创建 tag

```sh
git tag v0.1.0-rc.2
git push origin v0.1.0-rc.2
```

只为已经包含工作流的提交创建标签。标签也可用 `v0.1.0` 等稳定版本；预发布后缀生成 prerelease。版本数字不使用前导零，三个字段不超过 `65535`，不接受 build metadata。

从稳定版 `v0.1.5` 起，创建标签前必须将 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 和 `src-tauri/Cargo.lock` 中旅图自身的版本同步到目标版本并提交。不要替换依赖的同名版本数值。可复用现有函数：

```sh
node --input-type=module -e "import { synchronizeVersion } from './scripts/release.mjs'; synchronizeVersion(process.cwd(), 'v0.1.5');"
RELEASE_TAG=v0.1.5 node scripts/release.mjs check-version
```

`check-version` 不修改文件，核对四处旅图版本；省略 `RELEASE_TAG` 时以 `package.json` 为基准。主分支双平台 Verify 工作流运行该检查；发布 `resolve` 对 v0.1.5 起的稳定标签读取**标签对应提交**的四个文件，拒绝与标签不一致。先提交并正常推送 main，确认最终候选 SHA 的 macOS 和 Windows Verify 均成功，再将稳定标签指向该 SHA 并推送。不能以旧提交的绿灯替代，也不得在失败时移动已推送标签。

为保留历史重试约定，v0.1.5 之前的标签与所有预发布标签不新增上述 tag→源码版本限制；它们继续在一次性 runner checkout 中同步版本。新稳定版也保留 CI 的防御性同步，不回写仓库或移动标签。FFmpeg/FFprobe 从固定校验值的源码在目标平台构建；安装包不包含本机资料库、测试照片和模型权重。

产物示例：

```text
Travel-Gallery-0.1.0-rc.2-macOS-arm64.dmg
Travel-Gallery-0.1.0-rc.2-Windows-x64-setup.exe
Travel-Gallery-0.1.0-rc.2-macOS-arm64.app.tar.gz
Travel-Gallery-0.1.0-rc.2-macOS-arm64.app.tar.gz.sig
Travel-Gallery-0.1.0-rc.2-Windows-x64-setup.exe.sig
latest.json
macos-arm64.json
windows-x64.json
SHA256SUMS.txt
CHANGELOG.md
RELEASE-NOTES.md
```

两个平台都成功后才创建草稿、上传并发布；已有可变 Release 可补齐同名附件。启用 immutable releases 的仓库应推送新标签，由工作流上传草稿附件后发布；已发布的不可变版本不能覆盖。Actions 中转附件仅保留 1 天。

重试：Actions → Release desktop installers → Run workflow，填写已有标签。修改工作流后使用新版本标签，已有标签始终指向原提交。

## GitHub Pages 项目官网

官网源码位于 `site/`，通过独立工作流 `.github/workflows/pages.yml` 发布到：

`https://merlinalex1028.github.io/travel-gallery/`

在仓库 Settings → Pages 将 Source 设为 **GitHub Actions**。工作流使用 `github-pages` Environment；只有部署任务需要 `pages: write` 与 `id-token: write`。无需 Node 依赖安装，也不构建或启动桌面应用。

以下情况会更新官网：

- `main` 上的官网源码、公共品牌资源或构建脚本变化。
- 发布、编辑或调整 GitHub Release 类型，自动更新下载信息。
- `Release desktop installers` 工作流成功结束；覆盖使用 `GITHUB_TOKEN` 自动发布、不触发后续 `release` 工作流的情况。
- 在 Actions → Deploy project website 中手动运行。

构建时从 Releases 解析包含两个平台安装包的最新正式版本；尚无正式版本时使用最新预发布，并在页面明确标注。未加载下载信息时，链接回退到 Releases 页面。官网不会在访客浏览时调用 GitHub API，也没有统计脚本或第三方字体服务。

本地预览：

```sh
pnpm site:build
pnpm site:preview
# 打开 http://127.0.0.1:4173/site/
```

需要核对特定发布数据时，将 GitHub Releases API 返回的数组保存到临时文件，再运行：

```sh
node scripts/build-site.mjs --releases /path/to/temporary-releases.json
```

发布包仅包含静态 HTML、CSS、JavaScript、生成的下载信息、公共 Logo、本地字体及其许可、内置风景插画和公开演示界面图。内部协作记录、用户媒体、资料库、模型和安装包均不打入官网。演示图使用内置示例素材，不包含用户照片。

## 可选的正式签名

准备好以下身份后，将仓库 Actions Variable `RELEASE_SIGNING` 改为 `signed`。此模式缺少任何配置都会报错，不自动降级。

### macOS

需要 Apple Developer Program 的 Developer ID Application 证书，以及 Apple 公证身份。在 `release-signing` Environment 或仓库配置：

| Secret                       | 内容                                                               |
| ---------------------------- | ------------------------------------------------------------------ |
| `APPLE_CERTIFICATE`          | 带私钥、有密码的 Developer ID Application `.p12` 文件的单行 base64 |
| `APPLE_CERTIFICATE_PASSWORD` | `.p12` 导出密码                                                    |
| `APPLE_SIGNING_IDENTITY`     | 完整身份，如 `Developer ID Application: Name (ABCDE12345)`         |
| `APPLE_API_KEY`              | App Store Connect 团队 API Key 的 Key ID                           |
| `APPLE_API_ISSUER`           | 对应 Issuer ID                                                     |
| `APPLE_API_PRIVATE_KEY`      | `.p8` 私钥完整文本，保留换行                                       |

工作流签名、公证 App，随后签名验证、公证外层 DMG，并验证两个票据。临时私钥在结束时删除。首次公证可能等待较久。

### Windows

接入 Microsoft Azure Artifact Signing 的 Public Trust certificate profile，通过 GitHub OIDC 获取短期授权。

| 类型     | 名称                        | 内容                                                           |
| -------- | --------------------------- | -------------------------------------------------------------- |
| Secret   | `AZURE_CLIENT_ID`           | Entra application Client ID                                    |
| Secret   | `AZURE_TENANT_ID`           | Tenant ID                                                      |
| Secret   | `AZURE_SUBSCRIPTION_ID`     | 签名账户订阅 ID                                                |
| Variable | `ARTIFACT_SIGNING_ENDPOINT` | 账户 HTTPS endpoint，例如 `https://eus.codesigning.azure.net/` |
| Variable | `ARTIFACT_SIGNING_ACCOUNT`  | 签名账户名                                                     |
| Variable | `ARTIFACT_SIGNING_PROFILE`  | Public Trust certificate profile 名                            |
| Variable | `WINDOWS_PUBLISHER_NAME`    | 已验证发布者的证书 SimpleName/CN，精确匹配                     |

在 Azure 完成身份验证并创建签名 profile，建立 Entra application/service principal，配置 federated credential：

- Issuer：`https://token.actions.githubusercontent.com`
- Audience：`api://AzureADTokenExchange`
- Subject：`repo:OWNER/REPOSITORY:environment:release-signing`

在 profile 范围赋予 service principal `Artifact Signing Certificate Profile Signer` 角色。使用微软 `ArtifactSigning 0.1.20` 模块，长时间编译结束后才登录；Tauri 在封装时对主程序、辅助程序、卸载程序和安装程序调用签名钩子，并验证发布者和时间戳。

有效签名不保证所有新版本都无 SmartScreen 提示。GitHub 构建证明和自动更新签名也不替代系统代码签名。

参考：[Tauri macOS 签名](https://v2.tauri.app/distribute/sign/macos/)、[Microsoft 签名服务](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-signing-integrations)、[OIDC 设置](https://github.com/Azure/artifact-signing-action/blob/main/docs/OIDC.md)。

## 本地检查

```sh
node --test scripts/tests/release.test.mjs scripts/tests/media-tools-build.test.mjs
bash -n scripts/verify-macos-release.sh
```

还需使用 actionlint 检查工作流；真实平台构建与安装以 GitHub runner 和目标设备结果为准。
