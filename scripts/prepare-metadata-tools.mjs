// Build-time acquisition only. No installer, remote script or user-level installation is run.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  lstatSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
export const profile = JSON.parse(
  readFileSync(new URL('../third-party/metadata-tools/profile.json', import.meta.url)),
);
export const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const recipe = () =>
  createHash('sha256')
    .update(readFileSync(fileURLToPath(import.meta.url)))
    .update(readFileSync(path.join(root, 'scripts/metadata-tool-archive.py')))
    .update(JSON.stringify(fileManifest(path.join(root, 'third-party/metadata-tools'))))
    .digest('hex');

export function fileManifest(directory) {
  const result = {};
  function visit(folder) {
    for (const name of readdirSync(folder).sort()) {
      const file = path.join(folder, name);
      const info = lstatSync(file);
      if (info.isSymbolicLink()) throw new Error('Metadata tool contains a symlink.');
      if (info.isDirectory()) visit(file);
      else if (info.isFile()) result[path.relative(directory, file).split(path.sep).join('/')] = digest(file);
      else throw new Error('Metadata tool contains a non-regular file.');
    }
  }
  visit(directory);
  return result;
}

export function verifyMetadataTools(directory) {
  const marker = JSON.parse(readFileSync(path.join(directory, 'build-info.json'), 'utf8'));
  if (marker.version !== profile.version || marker.sourceSha256 !== profile.source.sha256)
    throw new Error('Metadata tool version/source mismatch.');
  const actual = fileManifest(directory);
  delete actual['build-info.json'];
  if (JSON.stringify(actual) !== JSON.stringify(marker.files))
    throw new Error('Metadata tool files differ from the verified preparation.');
  return marker;
}

export function prepare() {
  const windows = process.platform === 'win32';
  if (!['darwin', 'win32'].includes(process.platform) || (windows && process.arch !== 'x64'))
    throw new Error('Metadata tools require macOS or native Windows x64.');
  const destination = path.join(root, 'src-tauri/resources/metadata-tools');
  if (existsSync(path.join(destination, 'build-info.json'))) {
    const info = verifyMetadataTools(destination);
    if (info.platform !== process.platform)
      throw new Error(
        'Metadata tools belong to a different platform; remove this generated directory before preparing.',
      );
    if (info.recipeSha256 === recipe()) return;
  }
  const downloadCache = path.join(root, '.cache/metadata-tools', profile.version);
  mkdirSync(downloadCache, { recursive: true });
  function acquire(spec, envName) {
    const archive = path.join(downloadCache, spec.archive);
    if (!existsSync(archive) || digest(archive) !== spec.sha256) {
      const part = archive + '.part';
      if (process.env[envName]) copyFileSync(process.env[envName], part);
      else
        execFileSync(
          windows ? 'curl.exe' : '/usr/bin/curl',
          [
            '--fail',
            '--location',
            '--proto',
            '=https',
            '--proto-redir',
            '=https',
            '--retry',
            '2',
            '--max-time',
            '240',
            spec.url,
            '--output',
            part,
          ],
          { stdio: 'inherit' },
        );
      if (digest(part) !== spec.sha256) {
        rmSync(part);
        throw new Error('Metadata tool archive checksum mismatch; nothing was executed.');
      }
      renameSync(part, archive);
    }
    return archive;
  }
  const staging = mkdtempSync(path.join(downloadCache, 'prepare-'));
  try {
    const archive = acquire(profile.source, 'TRAVEL_GALLERY_EXIFTOOL_SOURCE');
    execFileSync(windows ? 'python' : 'python3', [
      path.join(root, 'scripts/metadata-tool-archive.py'),
      archive,
      path.join(staging, 'source'),
    ]);
    const source = path.join(staging, 'source', `Image-ExifTool-${profile.version}`);
    const output = path.join(staging, 'output');
    mkdirSync(output);
    cpSync(path.join(source, 'lib'), path.join(output, 'lib'), { recursive: true });
    for (const name of ['exiftool', 'README', 'Changes', 'perl-README', 'html']) {
      if (existsSync(path.join(source, name)))
        cpSync(path.join(source, name), path.join(output, name), { recursive: true });
    }
    // Keep the exact corresponding source and terms with every distribution.
    copyFileSync(archive, path.join(output, profile.source.archive));
    for (const name of ['LICENSE.txt', 'COPYRIGHT.txt'])
      copyFileSync(path.join(root, 'third-party/metadata-tools', name), path.join(output, name));
    if (windows) {
      const windowsArchive = acquire(profile.windows, 'TRAVEL_GALLERY_EXIFTOOL_WINDOWS');
      const extracted = path.join(staging, 'windows');
      execFileSync('python', [
        path.join(root, 'scripts/metadata-tool-archive.py'),
        windowsArchive,
        extracted,
      ]);
      const folders = [extracted, ...readdirSync(extracted).map((name) => path.join(extracted, name))];
      const folder = folders.find((folder) => existsSync(path.join(folder, 'exiftool(-k).exe')));
      if (!folder) throw new Error('Official Windows executable missing.');
      copyFileSync(path.join(folder, 'exiftool(-k).exe'), path.join(output, 'exiftool.exe'));
      cpSync(path.join(folder, 'exiftool_files'), path.join(output, 'exiftool_files'), { recursive: true });
      copyFileSync(windowsArchive, path.join(output, profile.windows.archive));
      cpSync(path.join(root, 'third-party/metadata-tools/windows'), path.join(output, 'runtime-notices'), {
        recursive: true,
      });
    } else {
      execFileSync('/usr/bin/perl', ['-MCompress::Zlib', '-MDigest::MD5', '-MEncode', '-e', 'exit 0']);
    }
    const command = windows ? path.join(output, 'exiftool_files/perl.exe') : '/usr/bin/perl';
    const args = [
      path.join(output, windows ? 'exiftool_files/exiftool.pl' : 'exiftool'),
      '-config',
      '',
      '-ver',
    ];
    const env = { ...process.env, PATH: '' };
    for (const name of ['PERL5OPT', 'PERL5LIB', 'PERLLIB', 'PERLIO', 'EXIFTOOL_HOME']) delete env[name];
    if (execFileSync(command, args, { encoding: 'utf8', env }).trim() !== profile.version)
      throw new Error('Prepared metadata tool version mismatch.');
    const files = fileManifest(output);
    writeFileSync(
      path.join(output, 'build-info.json'),
      JSON.stringify(
        {
          version: profile.version,
          platform: process.platform,
          recipeSha256: recipe(),
          sourceSha256: profile.source.sha256,
          ...(windows ? { windowsSha256: profile.windows.sha256 } : { interpreter: '/usr/bin/perl' }),
          files,
        },
        null,
        2,
      ) + '\n',
    );
    mkdirSync(path.dirname(destination), { recursive: true });
    const previous = path.join(staging, 'previous');
    if (existsSync(destination)) renameSync(destination, previous);
    try {
      renameSync(output, destination);
    } catch (error) {
      if (existsSync(previous)) renameSync(previous, destination);
      throw error;
    }
    verifyMetadataTools(destination);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

// Called only after the existing signing hook has verified every runtime EXE/DLL.
function sealSigned() {
  if (process.platform !== 'win32' || process.env.RELEASE_SIGNING !== 'signed')
    throw new Error('Signing seals require the native signed Windows release workflow.');
  const directory = path.join(root, 'src-tauri/resources/metadata-tools');
  const marker = JSON.parse(readFileSync(path.join(directory, 'build-info.json'), 'utf8'));
  const actual = fileManifest(directory);
  delete actual['build-info.json'];
  const changed = Object.keys(actual).filter((name) => actual[name] !== marker.files[name]);
  if (
    Object.keys(actual).length !== Object.keys(marker.files).length ||
    changed.some((name) => !/\.(exe|dll)$/i.test(name))
  )
    throw new Error('Signing changed a non-executable metadata resource.');
  marker.upstreamFiles ??= marker.files;
  marker.files = actual;
  marker.signed = true;
  writeFileSync(path.join(directory, 'build-info.json'), JSON.stringify(marker, null, 2) + '\n');
  verifyMetadataTools(directory);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--verify')
    verifyMetadataTools(process.argv[3] ?? path.join(root, 'src-tauri/resources/metadata-tools'));
  else if (process.argv[2] === '--seal-signed') sealSigned();
  else if (process.argv.length === 2) prepare();
  else throw new Error('Expected no arguments, --verify [directory], or --seal-signed.');
}
