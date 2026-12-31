#!/usr/bin/env bash
set -euo pipefail

repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
agent="$(dirname "$repo")/nubols-agent"
export PATH="$HOME/.bun/bin:$HOME/.cargo/bin:$PATH"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"
cd "$repo"
if [[ "${NUBOLS_SKIP_RUNTIME_BUILD:-0}" != 1 ]]; then
  make -C "$agent" -j2 nubols
fi
bun install --frozen-lockfile
runtime_metadata="$(mktemp)"
trap 'rm -f "$runtime_metadata"' EXIT
"$agent/nubols" --version > "$runtime_metadata"
bun scripts/verify-release.ts "$runtime_metadata"
bun run desktop:build:linux

version="$(python3 -c 'import json; print(json.load(open("src-tauri/tauri.conf.json"))["version"])')"
output="${NUBOLS_BUNDLE_OUTPUT:-$HOME/Downloads/Nubols}/$version-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$output/Nubols-portable/runtime"
cp src-tauri/target/release/bundle/deb/*.deb "$output/"
cp src-tauri/target/release/bundle/appimage/*.AppImage "$output/"
cp src-tauri/target/release/nubols-desktop "$output/Nubols-portable/Nubols"
cp "$agent/nubols" "$output/Nubols-portable/runtime/nubols"
chmod +x "$output/Nubols-portable/Nubols" "$output/Nubols-portable/runtime/nubols"
"$agent/nubols" --version > "$output/Nubols-portable/runtime-version.json"
printf '%s\n' 'Run ./Nubols. Requires GTK 3, WebKitGTK 4.1, libcurl and OpenSSL 3.' \
    'Built on Ubuntu 24.04; older glibc systems are not supported by this build.' \
    'All releases share ~/.nubols, which keeps provider credentials and chats. New chats start in ~/Nubols.' \
    > "$output/Nubols-portable/README.txt"
tar -C "$output" -czf "$output/Nubols-portable-linux-x86_64.tar.gz" Nubols-portable
(cd "$output" && sha256sum ./*.deb ./*.AppImage ./*.tar.gz > SHA256SUMS)
printf '\nDesktop bundles: %s\n' "$output"
