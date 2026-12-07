import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyUpdateSignature } from './update-signature.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
export const platforms = {
  'macos-arm64': { target: 'aarch64-apple-darwin', folder: 'dmg', extension: '.dmg' },
  'windows-x64': { target: 'x86_64-pc-windows-msvc', folder: 'nsis', extension: '.exe' },
};
const updaterPublicKey = () =>
  JSON.parse(readFileSync(path.join(root, 'src-tauri/tauri.conf.json'), 'utf8')).plugins.updater.pubkey;
export function updateAssetName(tag, platform) {
  return platform === 'macos-arm64'
    ? `Travel-Gallery-${releaseVersion(tag)}-macOS-arm64.app.tar.gz`
    : assetName(tag, platform);
}

export function releaseVersion(tag) {
  const match = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(
    tag ?? '',
  );
  if (
    !match ||
    match.slice(1, 4).some((part) => Number(part) > 65535) ||
    match[4]?.split('.').some((part) => /^\d+$/.test(part) && /^0\d/.test(part))
  ) {
    throw new Error(
      'Release tag must be vMAJOR.MINOR.PATCH, optionally with a SemVer prerelease (e.g. v1.2.3-beta.1); components must fit Windows version fields.',
    );
  }
  return tag.slice(1);
}

export function assetName(tag, platform) {
  const version = releaseVersion(tag);
  if (platform === 'macos-arm64') return `Travel-Gallery-${version}-macOS-arm64.dmg`;
  if (platform === 'windows-x64') return `Travel-Gallery-${version}-Windows-x64-setup.exe`;
  throw new Error(`Unsupported release platform: ${platform}`);
}

function run(command, args, cwd = root) {
  return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function requireEnvironment(names) {
  const missing = names.filter((name) => !process.env[name]?.trim());
  if (missing.length)
    throw new Error(`Missing release configuration: ${missing.join(', ')}. See docs/RELEASING.md.`);
}

export function releaseSigningMode(value = process.env.RELEASE_SIGNING ?? 'unsigned') {
  if (!['signed', 'unsigned'].includes(value)) throw new Error('RELEASE_SIGNING must be signed or unsigned.');
  return value;
}

export function signingDescription(platform, mode = releaseSigningMode()) {
  if (!platforms[platform]) throw new Error(`Unsupported release platform: ${platform}`);
  releaseSigningMode(mode);
  if (mode === 'unsigned') return platform === 'macos-arm64' ? 'ad-hoc; not notarized' : 'unsigned';
  return platform === 'macos-arm64' ? 'Developer ID; notarized and stapled' : 'Authenticode; timestamped';
}

export function synchronizeVersion(directory, tag) {
  const version = releaseVersion(tag);
  const updates = new Map();
  for (const name of ['package.json', 'src-tauri/tauri.conf.json']) {
    const value = JSON.parse(readFileSync(path.join(directory, name), 'utf8'));
    value.version = version;
    updates.set(name, `${JSON.stringify(value, null, 2)}\n`);
  }
  for (const [name, pattern] of [
    ['src-tauri/Cargo.toml', /(\[package\]\s*\nname = "travel-gallery"\s*\nversion = ")[^"]+(")/g],
    ['src-tauri/Cargo.lock', /(\[\[package\]\]\s*\nname = "travel-gallery"\s*\nversion = ")[^"]+(")/g],
  ]) {
    const text = readFileSync(path.join(directory, name), 'utf8');
    if ([...text.matchAll(pattern)].length !== 1)
      throw new Error(`Cannot uniquely locate travel-gallery version in ${name}`);
    updates.set(
      name,
      text.replace(pattern, (_match, before, after) => `${before}${version}${after}`),
    );
  }
  // Validate every file before changing any of them; the caller owns this checkout.
  for (const [name, text] of updates) writeFileSync(path.join(directory, name), text);
}

// Stable tags from v0.1.5 commit their versions. Older tags and prereleases
// retain the disposable-checkout synchronization used by historical retries.
export function requiresCommittedVersion(tag) {
  const version = releaseVersion(tag);
  if (version.includes('-')) return false;
  const [major, minor, patch] = version.split('.').map(Number);
  return major > 0 || minor > 1 || (minor === 1 && patch >= 5);
}

export function checkSourceVersion(readSource, tag) {
  const expected = releaseVersion(tag);
  const versions = {};
  for (const name of ['package.json', 'src-tauri/tauri.conf.json'])
    versions[name] = JSON.parse(readSource(name)).version;
  for (const [name, pattern] of [
    ['src-tauri/Cargo.toml', /\[package\]\s*\nname = "travel-gallery"\s*\nversion = "([^"]+)"/g],
    ['src-tauri/Cargo.lock', /\[\[package\]\]\s*\nname = "travel-gallery"\s*\nversion = "([^"]+)"/g],
  ]) {
    const matches = [...readSource(name).matchAll(pattern)];
    if (matches.length !== 1) throw new Error(`Cannot uniquely locate travel-gallery version in ${name}`);
    versions[name] = matches[0][1];
  }
  for (const [name, version] of Object.entries(versions))
    if (version !== expected)
      throw new Error(`Source version mismatch in ${name}: expected ${expected}, got ${version}`);
  return expected;
}

export function signingConfig(directory, platform, mode = releaseSigningMode()) {
  releaseSigningMode(mode);
  if (mode === 'unsigned') {
    if (platform === 'macos-arm64')
      return { bundle: { macOS: { signingIdentity: '-', hardenedRuntime: false } } };
    if (platform === 'windows-x64')
      return { bundle: { windows: { signCommand: null, certificateThumbprint: null } } };
    throw new Error(`Unsupported release platform: ${platform}`);
  }
  if (platform === 'macos-arm64') return { bundle: { macOS: { hardenedRuntime: true } } };
  if (platform !== 'windows-x64') throw new Error(`Unsupported release platform: ${platform}`);
  return {
    bundle: {
      windows: {
        signCommand: {
          cmd: 'pwsh',
          args: [
            '-NoProfile',
            '-NonInteractive',
            '-File',
            path.join(directory, 'scripts/sign-windows.ps1'),
            '-FilePath',
            '%1',
          ],
        },
      },
    },
  };
}

function validateCommit(commit) {
  if (!/^[0-9a-f]{40}$/.test(commit ?? ''))
    throw new Error('Expected a resolved 40-character release commit SHA.');
}

export function releaseChangelog(markdown, tag) {
  const version = releaseVersion(tag);
  const headings = [...markdown.replaceAll('\r\n', '\n').matchAll(/^## (.+)$/gm)];
  const matches = headings.filter((heading) => heading[1].startsWith(`[${version}]`));
  if (matches.length !== 1) throw new Error(`Expected one CHANGELOG.md entry for ${tag}.`);
  const heading = matches[0];
  const date = heading[1].match(/^\[[^\]]+\] - (\d{4}-\d{2}-\d{2})$/)?.[1];
  if (!date || Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)
    throw new Error(`Expected a valid YYYY-MM-DD date for ${tag} in CHANGELOG.md.`);
  const normalized = markdown.replaceAll('\r\n', '\n');
  const next = headings[headings.indexOf(heading) + 1];
  const body = normalized
    .slice(heading.index + heading[0].length, next?.index ?? normalized.length)
    .replace(/^\[[^\]\n]+\]: .+$/gm, '')
    .trim();
  const languages = [...body.matchAll(/^### (.+)$/gm)];
  if (
    languages.length !== 2 ||
    languages[0][1] !== '简体中文' ||
    languages[1][1] !== 'English' ||
    /\b(?:TODO|TBD)\b|待填写|待补充/u.test(body)
  )
    throw new Error(`CHANGELOG.md entry for ${tag} needs complete 简体中文 and English sections.`);
  for (let i = 0; i < languages.length; i++) {
    const section = body.slice(
      languages[i].index + languages[i][0].length,
      languages[i + 1]?.index ?? body.length,
    );
    if (!/^- \S.+/m.test(section)) throw new Error(`Empty ${languages[i][1]} changelog for ${tag}.`);
  }
  return `## ${version} - ${date}\n\n${body}`;
}

export function releaseNotes(markdown, tag, commit, mode = releaseSigningMode()) {
  validateCommit(commit);
  const changes = releaseChangelog(markdown, tag);
  releaseSigningMode(mode);
  const repository = 'https://github.com/merlinalex1028/travel-gallery';
  const prerelease = releaseVersion(tag).includes('-');
  return `# Travel Gallery ${tag}

${changes}

## 安装与校验 / Installation and verification

### 简体中文

- **渠道**：${prerelease ? '预发布体验版，可能存在正式版没有的问题；需手动下载安装，不进入正式版自动更新渠道。' : '正式版；已安装且支持应用内更新的发行版可在「设置 → 应用更新」手动检查。自动检查默认关闭，下载与安装仍需确认。'}
- **macOS**：Apple Silicon（arm64），macOS 13+；下载 DMG，拖入「应用程序」后从该目录启动。${mode === 'unsigned' ? '采用 ad-hoc 完整性签名，未经 Apple 公证，不具备系统信任的发布者签名。' : '采用 Developer ID 签名，已公证并附加票据。'}
- **Windows**：x64，Windows 10 / 11；下载 setup.exe，包含离线 WebView2 安装器。${mode === 'unsigned' ? '未做 Authenticode 发布者签名。' : '采用带时间戳的 Authenticode 发布者签名。'}
- **系统提示**：${mode === 'unsigned' ? 'Gatekeeper 或 SmartScreen 可能要求手动确认；请先核对校验值并按安装指南操作，无需关闭系统的全局安全功能。' : '组织策略或本机设置仍可能要求安装授权。'}
- **应用内更新**：安装前会验证更新包的完整性、来源和版本。更新签名不替代操作系统发布者签名。
- **升级与数据**：安装前保存编辑，完成或取消全部后台任务（含暂停任务），备份资料库与原始媒体。覆盖安装沿用资料库，不重置整理记录；资料库备份不包含原始照片、视频或独立模型包。旧版没有更新入口时请手动安装。降级兼容性未验证，回退前请保留与旧版匹配的备份。
- **下载与校验**：使用本 Release 的安装包；Source code ZIP / tar.gz 是源码，不能直接安装。将对应安装包与 SHA256SUMS.txt 下载到同一目录，在 macOS 使用 \`shasum -a 256 文件名\`，Windows PowerShell 使用 \`Get-FileHash 文件名 -Algorithm SHA256\`，与清单中的值逐项比对；不匹配时停止安装。
- **安装指南**：详细操作见[中文指南](https://merlinalex1028.github.io/travel-gallery/guide.html#install)。

### English

- **Channel**: ${prerelease ? 'Prerelease for testing; it may contain issues absent from stable builds. Install manually; stable in-app updates do not install prereleases.' : 'Stable release. Installed release builds with update support can check in Settings → App updates. Automatic checks are off by default; downloads and installation require confirmation.'}
- **macOS**: Apple Silicon (arm64), macOS 13+. Download the DMG, drag the app into Applications and launch it from there. ${mode === 'unsigned' ? 'Ad-hoc integrity signing only, without Apple notarization or a system-trusted publisher signature.' : 'Developer ID signed, notarized and stapled.'}
- **Windows**: x64, Windows 10 / 11. Download setup.exe; an offline WebView2 installer is included. ${mode === 'unsigned' ? 'No Authenticode publisher signature.' : 'Authenticode signed and timestamped.'}
- **System prompts**: ${mode === 'unsigned' ? 'Gatekeeper or SmartScreen may require manual approval. Verify checksums and follow the installation guide; do not disable global system security.' : 'Organization policies or local settings may still require installation approval.'}
- **In-app updates**: The app verifies the update's integrity, origin and version before installation. Updater signing does not replace OS publisher signing.
- **Upgrades and data**: Save edits, finish or cancel all background tasks (including paused tasks), and back up the catalog and original media first. Installing over an existing version keeps the catalog and organization records. Catalog backups exclude originals and separate model packages. Install manually if the older app has no update setting. Downgrade compatibility is unverified; retain a backup compatible with the older version before reverting.
- **Downloads and checksums**: Use this Release's installer assets. Source code ZIP / tar.gz archives are not installers. Download the installer and SHA256SUMS.txt into the same folder. Run \`shasum -a 256 FILENAME\` on macOS or \`Get-FileHash FILENAME -Algorithm SHA256\` in Windows PowerShell, and compare the result with the manifest. Stop if they differ.
- **Installation guide**: See the [English installation guide](https://merlinalex1028.github.io/travel-gallery/en/guide.html#install) for detailed steps.

**源码提交 / Source commit**: [\`${commit}\`](${repository}/commit/${commit})
**版本记录 / Version history**: [CHANGELOG.md](${repository}/blob/${tag}/CHANGELOG.md)
`;
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

export function collectArtifact(directory, tag, commit, platform, publicKey = updaterPublicKey()) {
  validateCommit(commit);
  const filename = assetName(tag, platform);
  const spec = platforms[platform];
  const bundle = path.join(directory, 'src-tauri/target', spec.target, 'release/bundle', spec.folder);
  const candidates = readdirSync(bundle).filter((name) => name.endsWith(spec.extension));
  if (candidates.length !== 1)
    throw new Error(`Expected one ${platform} installer, found ${candidates.length}`);
  const source = path.join(bundle, candidates[0]);
  if (!statSync(source).isFile() || statSync(source).size === 0)
    throw new Error('Installer is missing or empty.');
  const output = path.join(directory, 'release-dist');
  mkdirSync(output, { recursive: true });
  const destination = path.join(output, filename);
  copyFileSync(source, destination);
  const updateFolder = platform === 'macos-arm64' ? path.join(bundle, '..', 'macos') : bundle;
  const updates =
    platform === 'macos-arm64'
      ? readdirSync(updateFolder).filter((name) => name.endsWith('.app.tar.gz'))
      : candidates;
  if (updates.length !== 1) throw new Error(`Expected one ${platform} updater artifact`);
  const updateSource = path.join(updateFolder, updates[0]);
  const signature = readFileSync(`${updateSource}.sig`, 'utf8').trim();
  verifyUpdateSignature(readFileSync(updateSource), signature, publicKey, releaseVersion(tag));
  const updateFile = updateAssetName(tag, platform);
  if (platform === 'macos-arm64') copyFileSync(updateSource, path.join(output, updateFile));
  writeFileSync(path.join(output, `${updateFile}.sig`), `${signature}\n`);
  const receipt = {
    tag,
    version: releaseVersion(tag),
    commit,
    platform,
    target: spec.target,
    signing: signingDescription(platform),
    file: filename,
    bytes: statSync(destination).size,
    sha256: sha256(destination),
    updater: { file: updateFile, bytes: statSync(updateSource).size, sha256: sha256(updateSource) },
  };
  writeFileSync(path.join(output, `${platform}.json`), `${JSON.stringify(receipt, null, 2)}\n`);
  return receipt;
}

export function verifyReleaseArtifacts(directory, tag, commit, publicKey = updaterPublicKey()) {
  validateCommit(commit);
  const files = [];
  const sums = [];
  const changelogPath = path.join(directory, 'CHANGELOG.md');
  const notesPath = path.join(directory, 'RELEASE-NOTES.md');
  const notes = releaseNotes(readFileSync(changelogPath, 'utf8'), tag, commit);
  if (readFileSync(notesPath, 'utf8') !== notes)
    throw new Error(
      'Release notes provenance mismatch: RELEASE-NOTES.md does not match CHANGELOG.md and release metadata.',
    );
  const manifest = {
    version: releaseVersion(tag),
    notes,
    platforms: {},
  };
  for (const platform of Object.keys(platforms)) {
    const file = assetName(tag, platform);
    const receiptName = `${platform}.json`;
    const receipt = JSON.parse(readFileSync(path.join(directory, receiptName), 'utf8'));
    const installer = path.join(directory, file);
    if (
      receipt.tag !== tag ||
      receipt.version !== releaseVersion(tag) ||
      receipt.commit !== commit ||
      receipt.platform !== platform ||
      receipt.target !== platforms[platform].target ||
      receipt.signing !== signingDescription(platform) ||
      receipt.file !== file ||
      receipt.bytes !== statSync(installer).size ||
      receipt.sha256 !== sha256(installer)
    ) {
      throw new Error(`Release artifact provenance/checksum mismatch: ${platform}`);
    }
    sums.push(`${receipt.sha256}  ${file}`);
    sums.push(`${sha256(path.join(directory, receiptName))}  ${receiptName}`);
    files.push(installer, path.join(directory, receiptName));
    const updateFile = updateAssetName(tag, platform);
    const updatePath = path.join(directory, updateFile);
    if (
      receipt.updater?.file !== updateFile ||
      receipt.updater.bytes !== statSync(updatePath).size ||
      receipt.updater.sha256 !== sha256(updatePath)
    )
      throw new Error(`Updater artifact provenance/checksum mismatch: ${platform}`);
    const signaturePath = `${updatePath}.sig`;
    const signature = readFileSync(signaturePath, 'utf8').trim();
    verifyUpdateSignature(readFileSync(updatePath), signature, publicKey, releaseVersion(tag));
    manifest.platforms[platform === 'macos-arm64' ? 'darwin-aarch64' : 'windows-x86_64'] = {
      url: `https://github.com/merlinalex1028/travel-gallery/releases/download/${tag}/${updateFile}`,
      signature,
    };
    if (updateFile !== file) {
      files.push(updatePath);
      sums.push(`${sha256(updatePath)}  ${updateFile}`);
    }
    files.push(signaturePath);
    sums.push(`${sha256(signaturePath)}  ${updateFile}.sig`);
  }
  const manifestPath = path.join(directory, 'latest.json');
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  files.push(manifestPath);
  sums.push(`${sha256(manifestPath)}  latest.json`);
  for (const file of [changelogPath, notesPath]) {
    files.push(file);
    sums.push(`${sha256(file)}  ${path.basename(file)}`);
  }
  const checksum = path.join(directory, 'SHA256SUMS.txt');
  writeFileSync(checksum, `${sums.join('\n')}\n`);
  return [...files, checksum];
}

async function existingRelease(tag) {
  requireEnvironment(['GH_TOKEN', 'GITHUB_REPOSITORY']);
  const response = await fetch(
    `https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/releases/tags/${encodeURIComponent(tag)}`,
    {
      headers: {
        Authorization: `Bearer ${process.env.GH_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    },
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Cannot inspect GitHub Release: HTTP ${response.status}`);
  const release = await response.json();
  if (release.immutable)
    throw new Error(
      'This published Release is immutable. Push a new version tag so assets can be attached to a draft before publication. See docs/RELEASING.md.',
    );
  return release;
}

async function main() {
  const [command, platform] = process.argv.slice(2);
  const tag =
    process.env.RELEASE_TAG ??
    (command === 'check-version'
      ? `v${JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version}`
      : undefined);
  const version = releaseVersion(tag);
  if (command === 'check-version') {
    console.log(
      `Source versions match ${checkSourceVersion((name) => readFileSync(path.join(root, name), 'utf8'), tag)}`,
    );
  } else if (command === 'check-changelog') {
    console.log(releaseChangelog(readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), tag));
  } else if (command === 'resolve') {
    const commit = run('git', ['rev-parse', '--verify', `refs/tags/${tag}^{commit}`]);
    validateCommit(commit);
    if (process.env.GITHUB_EVENT_NAME === 'push' && process.env.GITHUB_SHA !== commit) {
      throw new Error('Release tag moved after the push event.');
    }
    releaseChangelog(run('git', ['show', `${commit}:CHANGELOG.md`]), tag);
    if (requiresCommittedVersion(tag))
      checkSourceVersion((name) => run('git', ['show', `${commit}:${name}`]), tag);
    await existingRelease(tag);
    appendFileSync(process.env.GITHUB_OUTPUT, `tag=${tag}\nversion=${version}\ncommit=${commit}\n`);
  } else if (command === 'prepare') {
    // Never rewrite local release metadata or use a developer's signing identity by accident.
    if (process.env.GITHUB_ACTIONS !== 'true')
      throw new Error('Release preparation is only allowed in a disposable GitHub Actions checkout.');
    const expected = platform === 'macos-arm64' ? ['darwin', 'arm64'] : ['win32', 'x64'];
    if (!platforms[platform] || process.platform !== expected[0] || process.arch !== expected[1]) {
      throw new Error(`Wrong native release runner for ${platform}: ${process.platform}/${process.arch}`);
    }
    const mode = releaseSigningMode();
    requireEnvironment(['TAURI_SIGNING_PRIVATE_KEY']);
    if (mode === 'signed' && platform === 'macos-arm64') {
      requireEnvironment([
        'APPLE_CERTIFICATE',
        'APPLE_CERTIFICATE_PASSWORD',
        'APPLE_SIGNING_IDENTITY',
        'APPLE_API_KEY',
        'APPLE_API_ISSUER',
        'APPLE_API_PRIVATE_KEY',
      ]);
      if (!/^Developer ID Application: .+ \([A-Z0-9]{10}\)$/.test(process.env.APPLE_SIGNING_IDENTITY)) {
        throw new Error(
          'APPLE_SIGNING_IDENTITY must be a Developer ID Application identity, including its Team ID.',
        );
      }
      const key = path.join(process.env.RUNNER_TEMP, 'travel-gallery-notary.p8');
      writeFileSync(key, process.env.APPLE_API_PRIVATE_KEY, { mode: 0o600 });
      appendFileSync(process.env.GITHUB_ENV, `APPLE_API_KEY_PATH=${key}\n`);
    } else if (mode === 'signed') {
      requireEnvironment([
        'AZURE_CLIENT_ID',
        'AZURE_TENANT_ID',
        'AZURE_SUBSCRIPTION_ID',
        'ARTIFACT_SIGNING_ENDPOINT',
        'ARTIFACT_SIGNING_ACCOUNT',
        'ARTIFACT_SIGNING_PROFILE',
        'WINDOWS_PUBLISHER_NAME',
      ]);
      if (
        !/^https:\/\/[a-z0-9.-]+\.codesigning\.azure\.net\/?$/.test(process.env.ARTIFACT_SIGNING_ENDPOINT)
      ) {
        throw new Error(
          'ARTIFACT_SIGNING_ENDPOINT must be the HTTPS endpoint from your Azure Artifact Signing account.',
        );
      }
    }
    console.log(`Release mode: ${signingDescription(platform, mode)}`);
    synchronizeVersion(root, tag);
    const config = signingConfig(root, platform);
    config.bundle.createUpdaterArtifacts = true;
    writeFileSync(
      path.join(process.env.RUNNER_TEMP, 'travel-gallery-signing.json'),
      `${JSON.stringify(config, null, 2)}\n`,
    );
  } else if (command === 'collect') {
    console.log(JSON.stringify(collectArtifact(root, tag, process.env.RELEASE_COMMIT, platform), null, 2));
  } else if (command === 'publish') {
    const commit = process.env.RELEASE_COMMIT;
    const changelog = readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
    const notes = path.join(root, 'release-dist/RELEASE-NOTES.md');
    const rendered = releaseNotes(changelog, tag, commit);
    writeFileSync(path.join(root, 'release-dist/CHANGELOG.md'), changelog);
    writeFileSync(notes, rendered);
    const files = verifyReleaseArtifacts(path.join(root, 'release-dist'), tag, commit);
    // Check the remote tag again after the potentially long native builds.
    requireEnvironment(['GH_TOKEN', 'GITHUB_REPOSITORY']);
    const current = run('gh', [
      'api',
      `repos/${process.env.GITHUB_REPOSITORY}/commits/${encodeURIComponent(`refs/tags/${tag}`)}`,
      '--jq',
      '.sha',
    ]);
    if (current !== commit)
      throw new Error('Remote release tag changed during the build; refusing to publish.');
    const release = await existingRelease(tag);
    const repo = ['--repo', process.env.GITHUB_REPOSITORY];
    if (release) {
      run('gh', ['release', 'upload', tag, ...files, '--clobber', ...repo]);
      run('gh', ['release', 'edit', tag, '--notes-file', notes, ...repo]);
    } else {
      run('gh', [
        'release',
        'create',
        tag,
        ...files,
        '--draft',
        '--verify-tag',
        '--title',
        `Travel Gallery ${tag}`,
        '--notes-file',
        notes,
        ...(version.includes('-') ? ['--prerelease'] : []),
        ...repo,
      ]);
    }
    if (!release || release.draft) run('gh', ['release', 'edit', tag, '--draft=false', ...repo]);
    console.log(`Published both verified installers for ${tag} (${commit}).`);
  } else {
    throw new Error(
      'Usage: node scripts/release.mjs check-changelog|check-version|resolve|prepare PLATFORM|collect PLATFORM|publish',
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    if (error.stderr) console.error(String(error.stderr));
    process.exitCode = 1;
  });
}
