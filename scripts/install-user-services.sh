#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_BIN="$(command -v node || true)"
ADDON_PORT="${PORT:-7000}"
PROXY_PORT="${TUNNEL_PROXY_PORT:-7100}"
UNIT_SRC="${ROOT}/deploy/systemd"
UNIT_DST="${XDG_CONFIG_HOME:-${HOME}/.config}/systemd/user"

if [ -z "${NODE_BIN}" ]; then
  echo "Could not find node on PATH." >&2
  exit 1
fi

if ! systemctl --user show-environment >/dev/null 2>&1; then
  echo "No systemd user manager is available for ${USER}." >&2
  exit 1
fi

if [ ! -d "${UNIT_SRC}" ]; then
  echo "Missing ${UNIT_SRC}" >&2
  exit 1
fi

mkdir -p "${UNIT_DST}"

for template in "${UNIT_SRC}"/*.in; do
  unit_name="$(basename "${template}" .in)"
  "${NODE_BIN}" -e '
    const fs = require("node:fs");
    const [src, dst, root, nodeBin, addonPort, proxyPort] = process.argv.slice(1);
    const rendered = fs.readFileSync(src, "utf8")
      .replaceAll("@PROJECT_ROOT@", root)
      .replaceAll("@NODE_BIN@", nodeBin)
      .replaceAll("@ADDON_PORT@", addonPort)
      .replaceAll("@PROXY_PORT@", proxyPort);
    fs.writeFileSync(dst, rendered, { mode: 0o644 });
  ' "${template}" "${UNIT_DST}/${unit_name}" "${ROOT}" "${NODE_BIN}" "${ADDON_PORT}" "${PROXY_PORT}"
  chmod 0644 "${UNIT_DST}/${unit_name}"
done

systemctl --user daemon-reload
UNITS_TO_ENABLE=(
  stremio-doc-addon.service
  stremio-doc-health.timer
  stremio-doc-vod-refresh.timer
)
if [ -s "${ROOT}/data/tunnel-secret" ]; then
  UNITS_TO_ENABLE+=(stremio-doc-proxy.service)
  if [ -s "${ROOT}/data/tunnel-key" ]; then
    UNITS_TO_ENABLE+=(stremio-doc-tunnel.service)
  fi
else
  echo "Skipping stremio-doc-proxy/tunnel auto-start (no data/tunnel-secret configured)."
fi
systemctl --user enable --now "${UNITS_TO_ENABLE[@]}"

if ! loginctl enable-linger "${USER}" >/dev/null 2>&1; then
  echo "Warning: could not enable linger. The services may not start at boot until you log in." >&2
fi

echo "Installed user units in ${UNIT_DST}"
echo "Linger: $(loginctl show-user "${USER}" -p Linger --value 2>/dev/null || echo unknown)"
systemctl --user list-timers --all --no-pager | grep 'stremio-doc-' || true
echo "Manifest URL file: ${ROOT}/data/tunnel-manifest-url.txt"
