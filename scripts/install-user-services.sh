#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UNIT_SRC="${ROOT}/deploy/systemd"
UNIT_DST="${XDG_CONFIG_HOME:-${HOME}/.config}/systemd/user"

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
  sed "s|@PROJECT_ROOT@|${ROOT}|g" "${template}" > "${UNIT_DST}/${unit_name}"
  chmod 0644 "${UNIT_DST}/${unit_name}"
done

systemctl --user daemon-reload
systemctl --user enable --now \
  stremio-doc-addon.service \
  stremio-doc-proxy.service \
  stremio-doc-tunnel.service \
  stremio-doc-health.timer \
  stremio-doc-vod-refresh.timer

if ! loginctl enable-linger "${USER}" >/dev/null 2>&1; then
  echo "Warning: could not enable linger. The services may not start at boot until you log in." >&2
fi

echo "Installed user units in ${UNIT_DST}"
echo "Linger: $(loginctl show-user "${USER}" -p Linger --value 2>/dev/null || echo unknown)"
systemctl --user list-timers --all --no-pager | grep 'stremio-doc-' || true
echo "Manifest URL file: ${ROOT}/data/tunnel-manifest-url.txt"
