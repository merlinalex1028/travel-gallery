# 随包媒体工具

Travel Gallery 通过独立的 FFmpeg/FFprobe 子进程读取视频元信息、生成海报，不链接 FFmpeg 库。Release 只使用主程序旁随包工具；应用运行时不安装工具、不下载模型。WebView 内嵌播放由系统解码器负责。

## 构建

```sh
pnpm media:tools:build
node scripts/smoke-media-tools.mjs
```

版本、源码 URL 和 SHA-256 固定在 `third-party/media-tools/profile.json`；构建前校验源码归档，拒绝跨平台预编译二进制。输出为 Tauri sidecar 和 `src-tauri/resources/media-tools/` 下的对应源码、许可及构建材料。

macOS 在目标机器原生构建 arm64 或 x64，最低系统版本 13.0；x64 构建需要 nasm。

Windows x64 使用 MSYS2 UCRT64，所需软件包：

```text
make diffutils curl tar
mingw-w64-ucrt-x86_64-gcc
mingw-w64-ucrt-x86_64-nasm
mingw-w64-ucrt-x86_64-pkgconf
mingw-w64-ucrt-x86_64-zlib
```

`TRAVEL_GALLERY_MSYS2_ROOT` 可指定 MSYS2 根目录。FFmpeg 使用 GCC 编译，其 sidecar 文件名按 Rust 的 `x86_64-pc-windows-msvc` 桌面目标命名。构建脚本检查 PE 导入表，拒绝非系统运行库依赖。

工具只启用本地 `file` 协议，冒烟检查覆盖空 PATH、自建短视频、元数据、JPEG 海报及网络协议拒绝，不修改原始素材。源码缓存位于用户缓存目录 `travel-gallery/media-tools`，生成文件不纳入 Git。

## 许可材料

FFmpeg/FFprobe 使用 LGPL-2.1-or-later。固定源码、构建配置、许可和来源材料与应用一起分发。`pnpm notices` 生成应用内第三方告知及 `third-party/dependency-inventory.json`，`pnpm notices:check --self-test` 可核对现有材料。实际分发仍需核对适用的第三方授权及专利条件。

参考：[FFmpeg Windows 构建](https://ffmpeg.org/platform.html#Windows)、[MSYS2 CI](https://www.msys2.org/docs/ci/)。


## 完整照片元数据工具

`pnpm metadata:tools:prepare` 在构建时准备固定的 ExifTool 13.64；`pnpm desktop`、桌面构建及 `pnpm test:rust` 会调用此入口。版本、官方来源及 SHA-256 固定在 `third-party/metadata-tools/profile.json`；可用 `TRAVEL_GALLERY_EXIFTOOL_SOURCE` 和 Windows 的 `TRAVEL_GALLERY_EXIFTOOL_WINDOWS` 提供对应离线归档，仍须通过校验。下载缓存为仓库 `.cache/metadata-tools`，生成资源为 `src-tauri/resources/metadata-tools`，均不纳入 Git。

macOS 使用随包未修改脚本和库，固定调用 `/usr/bin/perl`，准备时检查 Compress::Zlib、Digest::MD5、Encode。Windows x64 使用官方便携包，保留 `exiftool.exe`、完整 `exiftool_files` 及原始运行库许可，不运行安装器；实际直接调用包内 `perl.exe` 与 `exiftool.pl`，让取消和超时回收直接管理解析进程，避免仅终止启动器。程序仅从随包位置启动工具，清空 PATH、禁用用户配置并移除 Perl 注入环境变量；运行时无安装、下载或媒体上传行为。

后端只允许既有照片 ID，使用授权来源目录内的只读文件句柄作为解析输入；独立 IPTC/IIM 仅在内存中封装 TIFF IPTC-NAA，不生成源目录文件。每个来源 30 秒、输出 32 MiB，附属文件输入 32 MiB；超过限制明确报告。来源按文件版本核对，可重建缓存纳入清理、容量淘汰和来源移除。现有照片摘要、整理记录及导出 XMP 内容不从该读取结果自动更新。

`node scripts/prepare-metadata-tools.mjs --verify [资源目录]` 核对文件完整清单，打包与 CI 检查会验证缺失、改变及额外文件。Windows 签名发布在打包前通过 `scripts/sign-metadata-tools.ps1` 对随包 EXE/DLL 调用现有签名钩子并逐个验证，保留原始清单和签名后清单；签名失败即终止，不降级。macOS 的脚本资源由完整 App 签名覆盖，发布和本地封包均核验资源清单。

清理测试环境先运行 `python3 scripts/cleanup-test-artifacts.py` 预览，再用 `--apply` 执行；预览包含其他任务的旧产物时，可重复使用 `--only-target 路径`，仅选择预览中属于本批的精确目标。此选项只缩小既有清理范围，仍执行进程、正式交付与数据保护检查。

ExifTool 沿用 Perl 的 Artistic / GPL 双许可。随包包含原始源码归档、版权与条款；Windows 另外保留上游运行库的原始许可材料。`pnpm notices` 和 `pnpm notices:check` 同步应用内告知与依赖清单，平台备选项均列入，清单不等同于具体发版的法律审核结论。
