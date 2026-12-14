#!/usr/bin/env python3
"""Verify reproducible packaging and non-destructive staging installation."""
from pathlib import Path
import hashlib, subprocess, tarfile, tempfile
root = Path(__file__).resolve().parents[1]
def build():
    subprocess.run(['python3', str(root / 'scripts/build-release.py')], check=True)
archive = root / 'dist/luci-theme-sandwich-0.1.2.tar.gz'
build()
first = hashlib.sha256(archive.read_bytes()).hexdigest()
with tempfile.TemporaryDirectory() as tmp:
    tmp = Path(tmp)
    extracted, stage = tmp / 'bundle', tmp / 'router'
    extracted.mkdir(); stage.mkdir()
    sentinel = stage / 'www/luci-static/resources/view/status/include/10_system.js'
    sentinel.parent.mkdir(parents=True)
    sentinel.write_text('existing LuCI status module')
    with tarfile.open(archive) as tar:
        for entry in tar.getmembers():
            assert not entry.name.startswith('/') and '..' not in Path(entry.name).parts
            assert entry.isfile(), 'Only regular files belong in the release'
            assert 'node_modules' not in entry.name and '/design/' not in entry.name
        tar.extractall(extracted, filter='data')
    installer = next(extracted.glob('*/install.sh'))
    assert (installer.parent / 'docs/deco-package-handover.md').is_file()
    subprocess.run(['sh', str(installer), '--root', str(stage)], check=True)
    assert sentinel.read_text() == 'existing LuCI status module'
    assert not (stage / 'etc/config').exists()
    for name in ['www/luci-static/resources/view/status/include/05_sandwich.js',
                 'usr/share/ucode/luci/template/themes/sandwich/header.ut',
                 'usr/share/luci-theme-sandwich/uninstall.sh',
                 'www/luci-static/resources/sandwich/deco.js',
                 'usr/share/rpcd/acl.d/luci-theme-sandwich-deco.json',
                 'etc/uci-defaults/30_luci-theme-sandwich']:
        assert (stage / name).is_file(), name
    assert (stage / 'usr/share/luci-theme-sandwich/uninstall.sh').stat().st_mode & 0o111
build()
assert first == hashlib.sha256(archive.read_bytes()).hexdigest()
print('PASS: reproducible archive, local assets, staging install, existing files preserved')
