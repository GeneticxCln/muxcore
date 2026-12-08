#!/usr/bin/env node
/**
 * Builds kodi/plugin.video.doc.iptv.zip for direct installation in Kodi
 * ("Add-ons -> Install from zip file").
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
const ZIP_PATH = path.join(KODI_DIR, `${ADDON_NAME}.zip`);

if (!fs.existsSync(path.join(ADDON_DIR, 'addon.xml'))) {
  console.error(`[build:kodi] Missing ${ADDON_DIR}/addon.xml`);
  process.exit(1);
}

// Validate Python syntax before packaging
execFileSync('python3', ['-m', 'py_compile', path.join(ADDON_DIR, 'default.py')], { stdio: 'inherit' });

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
            arc = os.path.relpath(full, root_dir)
            zf.write(full, arc)
print(f'[build:kodi] Created {zip_path} ({os.path.getsize(zip_path)} bytes)')`,
    KODI_DIR,
    ADDON_NAME,
    ZIP_PATH
  ],
  { stdio: 'inherit' }
);
