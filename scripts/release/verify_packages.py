"""Check the standalone Web packages and desktop artifacts built by CI."""
import argparse
import hashlib
import io
from pathlib import Path
import tarfile
from zipfile import ZipFile

from verify_web import check_web, linux_web_arch, require


def inspect_web(package, version, windows, arch='x64'):
    stem = 'RisuPost_' + version + ('_web_windows_x64' if windows else '_web_linux_' + arch)
    name = 'RisuPost-Web.exe' if windows else 'risupost-web'
    items = {stem + '/' + file for file in [name, 'dist.zip', 'LICENSE', 'START-HERE.ko.md', 'START-HERE.en.md']}
    if windows:
        with ZipFile(package) as z:
            require(set(z.namelist()) == items and len(z.namelist()) == len(items), 'unexpected Web zip contents')
            require(z.testzip() is None, 'damaged Web zip')
            require(z.read(stem + '/' + name)[:2] == b'MZ', 'missing Windows executable')
            screen = z.read(stem + '/dist.zip')
    else:
        with tarfile.open(package, 'r:gz') as z:
            require(set(z.getnames()) == items and len(z.getnames()) == len(items), 'unexpected Web tar contents')
            require(all(m.isfile() for m in z.getmembers()), 'unexpected link in Web tar')
            launcher = z.getmember(stem + '/' + name)
            require(launcher.mode & 0o100, 'Linux launcher is not executable')
            require(linux_web_arch(z.extractfile(launcher).read(20)) == arch, 'Linux web architecture mismatch')
            screen = z.extractfile(stem + '/dist.zip').read()
    with ZipFile(io.BytesIO(screen)) as archive:
        return check_web(archive, version, '')


def macos_package(folder, version):
    # Also runs on the Windows release host. The two macOS jobs mount
    # this same image, verify the app and launch it on the native CPU.
    name = 'RisuPost_' + version + '_macos_universal.dmg'
    dmg = folder / name
    manifest = (folder / 'SHA256SUMS.macos').read_text(encoding='utf-8').splitlines()
    require(dmg.stat().st_size > 512, 'truncated Apple disk image')
    with dmg.open('rb') as f:
        f.seek(-512, 2)
        require(f.read(4) == b'koly', 'missing Apple disk image trailer')
        f.seek(0)
        digest = hashlib.sha256()
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            digest.update(chunk)
    require(manifest == [digest.hexdigest() + '  ' + name], 'macOS CI digest or filename mismatch')
    return dmg


def linux_packages(folder, version):
    names = ['RisuPost_' + version + suffix for suffix in (
        '_linux_x86_64.AppImage', '_linux_amd64.deb', '_web_linux_x64.tar.gz')]
    hashes = {}
    for line in (folder / 'SHA256SUMS.linux').read_text(encoding='utf-8').splitlines():
        checksum, file = line.split('  ', 1)
        hashes[file] = checksum
    require(set(hashes) == set(names), 'unexpected Linux release manifest')
    for name in names:
        with (folder / name).open('rb') as f:
            require(hashlib.file_digest(f, 'sha256').hexdigest() == hashes[name], f'Linux CI digest mismatch for {name}')
    with (folder / names[0]).open('rb') as f:
        header = f.read(20)
        require(header.startswith(b'\x7fELF\x02') and header[8:11] == b'AI\x02' and header[18:20] == b'>\x00', 'invalid x64 AppImage')
    with (folder / names[1]).open('rb') as f:
        require(f.read(21) == b'!<arch>\ndebian-binary', 'invalid Debian package')
    inspect_web(folder / names[2], version, False)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('version')
    parser.add_argument('--linux', type=Path)
    parser.add_argument('--macos', type=Path)
    parser.add_argument('--web-windows', type=Path)
    parser.add_argument('--web-linux-arm64', type=Path)
    parser.add_argument('--desktop-zip', type=Path)
    args = parser.parse_args()
    if args.linux:
        linux_packages(args.linux, args.version)
    if args.macos:
        macos_package(args.macos, args.version)
    desktop = None
    if args.desktop_zip:
        with ZipFile(args.desktop_zip) as z:
            desktop = check_web(z, args.version, '')
    for package, windows, arch in [(args.web_windows, True, 'x64'), (args.web_linux_arm64, False, 'arm64')]:
        if package:
            files = inspect_web(package, args.version, windows, arch)
            if desktop is not None:
                require(files == desktop, f'{package.name} and desktop app screens differ')
    print('Checked release packages for ' + args.version)
