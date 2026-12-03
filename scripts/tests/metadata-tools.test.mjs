import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileManifest, profile, verifyMetadataTools } from '../prepare-metadata-tools.mjs';

test('metadata manifests reject changed, missing and unexpected files', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'travel-gallery-metadata-manifest-'));
  try {
    writeFileSync(path.join(root, 'own.txt'), 'owned fixture');
    const files = fileManifest(root);
    writeFileSync(
      path.join(root, 'build-info.json'),
      JSON.stringify({
        version: profile.version,
        sourceSha256: profile.source.sha256,
        files,
      }),
    );
    assert.equal(verifyMetadataTools(root).version, '13.64');
    writeFileSync(path.join(root, 'own.txt'), 'changed');
    assert.throws(() => verifyMetadataTools(root), /differ/);
    writeFileSync(path.join(root, 'own.txt'), 'owned fixture');
    writeFileSync(path.join(root, 'extra.txt'), 'unexpected');
    assert.throws(() => verifyMetadataTools(root), /differ/);
    rmSync(path.join(root, 'extra.txt'));
    rmSync(path.join(root, 'own.txt'));
    assert.throws(() => verifyMetadataTools(root), /differ/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('metadata manifests reject linked tool resources', () => {
  if (process.platform === 'win32') return; // Unix symlink semantics; extraction covers Windows link attributes below.
  const root = mkdtempSync(path.join(tmpdir(), 'travel-gallery-metadata-link-'));
  try {
    writeFileSync(path.join(root, 'own.txt'), 'owned fixture');
    symlinkSync('own.txt', path.join(root, 'link'));
    assert.throws(() => fileManifest(root), /symlink/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('metadata archive extraction rejects traversal and links for tar and Windows ZIP', () => {
  execFileSync(
    process.platform === 'win32' ? 'python' : 'python3',
    [
      '-c',
      `
import io, runpy, tarfile, tempfile, zipfile, stat
from pathlib import Path
extract = runpy.run_path('scripts/metadata-tool-archive.py')['extract']
with tempfile.TemporaryDirectory(prefix='travel-gallery-metadata-archive-') as tmp:
 root=Path(tmp)
 for index,name in enumerate(['../escape','/absolute','C:/outside','folder/../../escape','folder\\\\\\\\..\\\\\\\\..\\\\\\\\escape']):
  archive=root/f'bad-{index}.zip'
  with zipfile.ZipFile(archive,'w') as z:z.writestr(name,b'owned fixture')
  try:extract(archive,root/f'out-{index}')
  except ValueError:pass
  else:raise AssertionError(f'accepted ZIP traversal: {name}')
 archive=root/'link.zip'
 with zipfile.ZipFile(archive,'w') as z:
  entry=zipfile.ZipInfo('link');entry.create_system=3;entry.external_attr=(stat.S_IFLNK|0o777)<<16
  z.writestr(entry,'../outside')
 try:extract(archive,root/'zip-link')
 except ValueError:pass
 else:raise AssertionError('accepted ZIP symlink')
 for index,kind in enumerate([tarfile.SYMTYPE,tarfile.LNKTYPE]):
  archive=root/f'link-{index}.tar'
  with tarfile.open(archive,'w') as t:
   entry=tarfile.TarInfo('link');entry.type=kind;entry.linkname='../outside';t.addfile(entry)
  try:extract(archive,root/f'tar-link-{index}')
  except ValueError:pass
  else:raise AssertionError('accepted tar link')
 archive=root/'valid.tar'
 with tarfile.open(archive,'w') as t:
  entry=tarfile.TarInfo('source/own.txt');entry.size=3;t.addfile(entry,io.BytesIO(b'own'))
 extract(archive,root/'valid')
 assert (root/'valid/source/own.txt').read_bytes()==b'own'
 assert not (root/'escape').exists()
`,
    ],
    { cwd: path.resolve(import.meta.dirname, '../..'), stdio: 'pipe' },
  );
});

test('metadata batch cleanup can narrow reviewed targets without authorizing other paths', () => {
  execFileSync(
    process.platform === 'win32' ? 'python' : 'python3',
    [
      '-c',
      `
import runpy, tempfile
from pathlib import Path
select = runpy.run_path('scripts/cleanup-test-artifacts.py')['select_targets']
with tempfile.TemporaryDirectory(prefix='travel-gallery-metadata-cleanup-') as tmp:
 root=Path(tmp).resolve()
 own=root/'own'; other=root/'other'
 assert select([own,other],[own])==[own]
 assert select([own,other],None)==[own,other]
 for path in [root/'outside',root/'own/../other',root/'own/child']:
  try:select([own,other],[path])
  except ValueError:pass
  else:raise AssertionError('accepted an unreviewed cleanup path')
`,
    ],
    { cwd: path.resolve(import.meta.dirname, '../..'), stdio: 'pipe' },
  );
});
