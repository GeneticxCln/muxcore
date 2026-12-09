#!/usr/bin/env node
/**
 * Builds kodi/muxcore-kodi-plugin.zip for direct installation in Kodi
 * ("Add-ons -> Install from zip file").
 *
 * The archive is named for the MuxCore brand, but its top-level folder stays
 * `plugin.video.doc.iptv/` so Kodi keeps installing it under the frozen add-on id.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const KODI_DIR = path.join(ROOT_DIR, 'kodi');
const ADDON_NAME = 'plugin.video.doc.iptv';
const ADDON_DIR = path.join(KODI_DIR, ADDON_NAME);
const ZIP_PATH = path.join(KODI_DIR, 'muxcore-kodi-plugin.zip');

if (!fs.existsSync(path.join(ADDON_DIR, 'addon.xml'))) {
  console.error(`[build:kodi] Missing ${ADDON_DIR}/addon.xml`);
  process.exit(1);
}

// Validate Python syntax and XML structure before packaging
execFileSync(
  'python3',
  [
    '-c',
    `import os, py_compile, sys, xml.etree.ElementTree as ET
addon_dir = sys.argv[1]
for cur, dirs, files in os.walk(addon_dir):
    dirs[:] = [d for d in dirs if d != '__pycache__']
    for f in files:
        p = os.path.join(cur, f)
        if f.endswith('.py'):
            py_compile.compile(p, doraise=True)
        elif f.endswith('.xml'):
            ET.parse(p)
print('[build:kodi] Validated all .py and .xml files cleanly')`,
    ADDON_DIR
  ],
  { stdio: 'inherit' }
);

// Remove __pycache__ before zipping
const pycache = path.join(ADDON_DIR, '__pycache__');
if (fs.existsSync(pycache)) {
  fs.rmSync(pycache, { recursive: true, force: true });
}

// Build deterministic zip with top-level `plugin.video.doc.iptv/` directory
if (fs.existsSync(ZIP_PATH)) fs.unlinkSync(ZIP_PATH);
execFileSync(
  'python3',
  [
    '-c',
    `import os, sys, zipfile
root_dir, addon_name, zip_path = sys.argv[1], sys.argv[2], sys.argv[3]
addon_dir = os.path.join(root_dir, addon_name)
with zipfile.ZipFile(zip_path, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for cur, dirs, files in os.walk(addon_dir):
        dirs[:] = sorted(d for d in dirs if d != '__pycache__' and not d.startswith('.'))
        for fname in sorted(files):
            if fname.startswith('.') or fname.endswith('.pyc'):
                continue
            full = os.path.join(cur, fname)
            arc = os.path.relpath(full, root_dir).replace(os.sep, '/')
            zi = zipfile.ZipInfo(arc, date_time=(2026, 1, 1, 0, 0, 0))
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.external_attr = 0o644 << 16
            with open(full, 'rb') as fp:
                zf.writestr(zi, fp.read(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
print(f'[build:kodi] Created {zip_path} ({os.path.getsize(zip_path)} bytes)')`,
    KODI_DIR,
    ADDON_NAME,
    ZIP_PATH
  ],
  { stdio: 'inherit' }
);
