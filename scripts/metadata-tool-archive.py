"""Extract pinned metadata tools without links, traversal or unbounded expansion."""
import argparse
import stat
import tarfile
import zipfile
from pathlib import Path, PurePosixPath


def extract(archive, destination):
    destination = Path(destination)
    if destination.is_symlink():
        raise ValueError('Linked extraction destination')
    # Canonicalize the caller-owned root once (macOS temporary paths use /var -> /private/var).
    # Archive-controlled descendants are still checked individually below.
    destination = destination.resolve()
    destination.mkdir(parents=True, exist_ok=True)
    total = count = 0

    def target(name, size):
        nonlocal total, count
        path = PurePosixPath(name.replace('\\', '/'))
        if path.is_absolute() or '..' in path.parts or any(':' in p for p in path.parts):
            raise ValueError('Archive member escapes destination')
        total += size
        count += 1
        if total > 256 * 1024**2 or count > 6000:
            raise ValueError('Metadata archive exceeds extraction budget')
        result = destination.joinpath(*path.parts)
        if any(p.is_symlink() for p in [result, *result.parents]):
            raise ValueError('Linked extraction destination')
        return result

    if zipfile.is_zipfile(archive):
        with zipfile.ZipFile(archive) as source:
            for member in source.infolist():
                mode = member.external_attr >> 16
                if stat.S_ISLNK(mode) or (stat.S_IFMT(mode) not in (0, stat.S_IFREG, stat.S_IFDIR)):
                    raise ValueError('Non-regular archive member')
                output = target(member.filename, member.file_size)
                if member.is_dir():
                    output.mkdir(parents=True, exist_ok=True)
                else:
                    output.parent.mkdir(parents=True, exist_ok=True)
                    with output.open('xb') as stream:
                        stream.write(source.read(member))
    else:
        with tarfile.open(archive) as source:
            for member in source:
                if not member.isdir() and not member.isfile():
                    raise ValueError('Non-regular archive member')
                output = target(member.name, member.size)
                if member.isdir():
                    output.mkdir(parents=True, exist_ok=True)
                else:
                    output.parent.mkdir(parents=True, exist_ok=True)
                    with output.open('xb') as stream:
                        stream.write(source.extractfile(member).read())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive')
    parser.add_argument('destination')
    args = parser.parse_args()
    extract(args.archive, args.destination)
