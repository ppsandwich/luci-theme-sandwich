#!/usr/bin/env python3
"""Build a reproducible, architecture-independent manual install bundle."""
from pathlib import Path
import gzip, hashlib, io, shutil, tarfile, tempfile

ROOT = Path(__file__).resolve().parents[1]
VERSION = '0.1.3'
NAME = f'luci-theme-sandwich-{VERSION}'
out = ROOT / 'dist'
out.mkdir(exist_ok=True)
with tempfile.TemporaryDirectory() as tmp:
    stage = Path(tmp) / NAME
    payload = stage / 'payload'
    shutil.copytree(ROOT / 'htdocs', payload / 'www')
    shutil.copytree(ROOT / 'ucode', payload / 'usr/share/ucode/luci')
    shutil.copytree(ROOT / 'root', payload, dirs_exist_ok=True, ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
    shutil.copy2(ROOT / 'scripts/uninstall.sh', payload / 'usr/share/luci-theme-sandwich/uninstall.sh')
    shutil.copy2(ROOT / 'scripts/install.sh', stage / 'install.sh')
    shutil.copy2(ROOT / 'README.md', stage / 'README.md')
    shutil.copytree(ROOT / 'docs', stage / 'docs')
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode='w', format=tarfile.PAX_FORMAT) as tar:
        for path in sorted(stage.rglob('*')):
            if not path.is_file():
                continue
            info = tar.gettarinfo(str(path), arcname=str(path.relative_to(stage.parent)))
            info.uid = info.gid = 0
            info.uname = info.gname = 'root'
            info.mtime = 0
            info.mode = 0o755 if path.suffix == '.sh' or 'uci-defaults' in path.parts or 'init.d' in path.parts else 0o644
            with path.open('rb') as stream:
                tar.addfile(info, stream)
    target = out / (NAME + '.tar.gz')
    target.write_bytes(gzip.compress(raw.getvalue(), mtime=0))
    (out / (target.name + '.sha256')).write_text(hashlib.sha256(target.read_bytes()).hexdigest() + '  ' + target.name + '\n')
    print(f'{target}: {target.stat().st_size:,} bytes')
