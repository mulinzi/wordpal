#!/usr/bin/env python3
"""WordPal 商店包打包脚本（Chrome Web Store / Edge Add-ons 用）

与开发包的唯一区别：删除 manifest.json 的 "key" 字段。
- key 字段是 Chrome 规范字段，不能改名、不能替换，只能删（商店不允许带 key 上传，会直接打回）
- 删掉后商店重新分配扩展 ID（与开发包固定的 ifnoiihomfdmilnagdlnejeadkegdhnf 不同）
- 老用户迁移：先在开发版里「备份与迁移 → 备份全部数据」，装商店版后「恢复备份」，此后商店自动更新

用法：python3 make-store-zip.py
产物：wordpal-store-v<version>.zip（版本号读自 manifest.json）
"""
import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC = ROOT / 'wordpal'

# 与开发包打包清单保持一致：只打扩展运行所需文件
INCLUDE = [
    'manifest.json',
    'background.js',
    'lib/db.js', 'lib/sm2.js', 'lib/translator.js', 'lib/profile.js', 'lib/agentpack.js',
    'docs/DATA.md', 'docs/SKILL.md',
    'content/content.js', 'content/content.css',
    'popup/popup.html', 'popup/popup.js',
    'newtab/newtab.html', 'newtab/newtab.js',
    'options/options.html', 'options/options.js',
    'welcome/welcome.html', 'welcome/welcome.js',
    'icons/icon16.png', 'icons/icon32.png', 'icons/icon48.png', 'icons/icon128.png',
    'README.md',
]


def main():
    manifest = json.loads((SRC / 'manifest.json').read_text(encoding='utf-8'))
    version = manifest['version']
    assert 'key' in manifest, 'manifest.json 没有 key 字段？开发包应该带 key'
    store_manifest = {k: v for k, v in manifest.items() if k != 'key'}

    out = ROOT / f'wordpal-store-v{version}.zip'
    if out.exists():
        out.unlink()

    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        for rel in INCLUDE:
            data = (SRC / rel).read_bytes()
            # 私钥绝不进包（双保险：路径 + 内容）
            assert not rel.endswith('.pem')
            assert b'PRIVATE KEY' not in data, f'{rel} 含私钥内容！'
            if rel == 'manifest.json':
                data = json.dumps(store_manifest, ensure_ascii=False, indent=2).encode('utf-8')
            z.writestr(rel, data)

    # 回读校验：商店包里的 manifest 必须无 key，且与源文件除 key 外一致
    with zipfile.ZipFile(out) as z:
        names = z.namelist()
        assert len(names) == len(INCLUDE), names
        assert not any(n.endswith('.pem') for n in names)
        packed = json.loads(z.read('manifest.json').decode('utf-8'))
        assert 'key' not in packed, '商店包里还有 key！'
        assert packed == store_manifest
        assert packed['version'] == version

    size = out.stat().st_size
    print(f'✓ {out.name}（{size/1024:.1f} KB，{len(names)} 个文件）')
    print(f'  版本 {version} · manifest key 已删除 · 无私钥')
    print('  上传前确认：商店的隐私政策 URL、<all_urls> 权限说明已备好（见 docs/PUBLISHING.md）')


if __name__ == '__main__':
    sys.exit(main())
