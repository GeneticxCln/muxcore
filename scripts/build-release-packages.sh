#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="$(node -e 'console.log(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).version)' "${ROOT_DIR}/package.json")"
OUT_DIR="${ROOT_DIR}/release-artifacts"
BIN_PATH="${ROOT_DIR}/ui/src-tauri/target/release/muxcore-control-center"
ICON_PATH="${ROOT_DIR}/ui/src-tauri/icons/icon.png"

rm -rf "${OUT_DIR}"
mkdir -p "${OUT_DIR}"

echo "==> [1/6] Building OLED Control Center Web UI (v${VERSION})..."
npm --prefix "${ROOT_DIR}/ui" run build

echo "==> [2/6] Building Kodi add-on zip..."
npm --prefix "${ROOT_DIR}" run build:kodi
cp "${ROOT_DIR}/kodi/muxcore-kodi-plugin.zip" "${OUT_DIR}/muxcore-kodi-plugin.zip"

echo "==> [3/6] Building Tauri 2 native desktop binary + .deb & .rpm packages..."
rm -rf "${ROOT_DIR}/ui/src-tauri/target/release/bundle/deb" "${ROOT_DIR}/ui/src-tauri/target/release/bundle/rpm"
(
  cd "${ROOT_DIR}/ui"
  npx tauri build --bundles deb,rpm
)

# Collect Tauri-built .deb and .rpm with clean, standardized filenames
DEB_SRC="$(find "${ROOT_DIR}/ui/src-tauri/target/release/bundle/deb" -maxdepth 1 -name "*.deb" | head -n 1)"
RPM_SRC="$(find "${ROOT_DIR}/ui/src-tauri/target/release/bundle/rpm" -maxdepth 1 -name "*.rpm" | head -n 1)"

if [[ -n "${DEB_SRC}" && -f "${DEB_SRC}" ]]; then
  cp "${DEB_SRC}" "${OUT_DIR}/muxcore-control-center_${VERSION}_amd64.deb"
  echo "    Built: muxcore-control-center_${VERSION}_amd64.deb"
else
  echo "ERROR: .deb package not generated!" >&2
  exit 1
fi

if [[ -n "${RPM_SRC}" && -f "${RPM_SRC}" ]]; then
  cp "${RPM_SRC}" "${OUT_DIR}/muxcore-control-center-${VERSION}-1.x86_64.rpm"
  echo "    Built: muxcore-control-center-${VERSION}-1.x86_64.rpm"
else
  echo "ERROR: .rpm package not generated!" >&2
  exit 1
fi

echo "==> [4/6] Building Arch / CachyOS .pkg.tar.zst via makepkg..."
ARCH_WORK="$(mktemp -d)"
trap 'rm -rf "${ARCH_WORK}"' EXIT
cp "${BIN_PATH}" "${ARCH_WORK}/muxcore-control-center"
cp "${ICON_PATH}" "${ARCH_WORK}/muxcore-control-center.png"

cat > "${ARCH_WORK}/muxcore-control-center.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=MuxCore Control Center
Comment=OLED Control Center for MuxCore (Stremio / Kodi / Xtream)
Exec=/usr/bin/muxcore-control-center
Icon=muxcore-control-center
Terminal=false
Categories=AudioVideo;Video;Network;
StartupNotify=true
DESKTOP

cat > "${ARCH_WORK}/PKGBUILD" <<PKGBUILD
pkgname=muxcore-control-center
pkgver=${VERSION//-/.}
pkgrel=1
pkgdesc="OLED Control Center for MuxCore (Stremio / Kodi / Xtream)"
arch=('x86_64')
url="https://github.com/GeneticxCln/stremio-doc-iptv-addon"
license=('MIT')
depends=('webkit2gtk-4.1' 'gtk3' 'libayatana-appindicator')
options=('!strip' '!debug')

package() {
  install -Dm755 "\${startdir}/muxcore-control-center" "\${pkgdir}/usr/bin/muxcore-control-center"
  install -Dm644 "\${startdir}/muxcore-control-center.desktop" "\${pkgdir}/usr/share/applications/muxcore-control-center.desktop"
  install -Dm644 "\${startdir}/muxcore-control-center.png" "\${pkgdir}/usr/share/icons/hicolor/512x512/apps/muxcore-control-center.png"
}
PKGBUILD

if command -v makepkg >/dev/null 2>&1; then
  (
    cd "${ARCH_WORK}"
    PKGEXT='.pkg.tar.zst' makepkg -f --nodeps --skipinteg
  )
  ARCH_PKG="$(find "${ARCH_WORK}" -maxdepth 1 -name '*.pkg.tar.zst' | head -n 1)"
  cp "${ARCH_PKG}" "${OUT_DIR}/muxcore-control-center-${VERSION}-1-x86_64.pkg.tar.zst"
  echo "    Built: muxcore-control-center-${VERSION}-1-x86_64.pkg.tar.zst"
else
  echo "    SKIPPED: makepkg not found (non-Arch host) — Arch package is built by the CI release workflow."
fi

echo "==> [5/6] Building portable Linux desktop .tar.zst & server .tar.zst..."
PORTABLE_DIR="${ARCH_WORK}/muxcore-control-center-${VERSION}"
mkdir -p "${PORTABLE_DIR}"
cp "${BIN_PATH}" "${PORTABLE_DIR}/muxcore-control-center"
cp "${ICON_PATH}" "${PORTABLE_DIR}/icon.png"
cp "${ARCH_WORK}/muxcore-control-center.desktop" "${PORTABLE_DIR}/muxcore-control-center.desktop"
cat > "${PORTABLE_DIR}/install-user.sh" <<'INSTALLER'
#!/usr/bin/env bash
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$HOME/.local/bin" "$HOME/.local/share/applications" "$HOME/.local/share/icons/hicolor/512x512/apps"
install -m755 "$DIR/muxcore-control-center" "$HOME/.local/bin/muxcore-control-center"
install -m644 "$DIR/icon.png" "$HOME/.local/share/icons/hicolor/512x512/apps/muxcore-control-center.png"
BIN_ESCAPED="$(printf '%s\n' "$HOME/.local/bin/muxcore-control-center" | sed 's/[&|\\]/\\&/g')"
sed "s|^Exec=.*|Exec=\"${BIN_ESCAPED}\"|" "$DIR/muxcore-control-center.desktop" > "$HOME/.local/share/applications/muxcore-control-center.desktop"
echo "Installed MuxCore Control Center to ~/.local/bin/muxcore-control-center"
INSTALLER
chmod +x "${PORTABLE_DIR}/install-user.sh"

tar --zstd -cf "${OUT_DIR}/muxcore-control-center-${VERSION}-linux-x86_64.tar.zst" \
  -C "${ARCH_WORK}" "muxcore-control-center-${VERSION}"
echo "    Built: muxcore-control-center-${VERSION}-linux-x86_64.tar.zst"

# Portable server + pre-built UI archive
tar --zstd -cf "${OUT_DIR}/muxcore-${VERSION}-server.tar.zst" \
  -C "${ROOT_DIR}" \
  package.json package-lock.json README.md src scripts deploy doc/README.md ui/dist kodi/muxcore-kodi-plugin.zip
echo "    Built: muxcore-${VERSION}-server.tar.zst"

echo "==> [6/6] Generating SHA256SUMS.txt..."
(
  cd "${OUT_DIR}"
  sha256sum * > SHA256SUMS.txt
)

echo ""
echo "=== Release Artifacts Ready in release-artifacts/ ==="
ls -lh "${OUT_DIR}"
