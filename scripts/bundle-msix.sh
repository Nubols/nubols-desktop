#!/usr/bin/env bash
# Packs a built Nubols.exe as an MSIX, from WSL with the Windows SDK installed:
#   scripts/bundle-msix.sh <nubols-desktop.exe> <output folder on Windows>
# Unsigned: the Microsoft Store signs what is uploaded. For that, the identity
# is the one Partner Center shows under Product identity:
#   NUBOLS_MSIX_NAME, NUBOLS_MSIX_PUBLISHER (CN=...), NUBOLS_MSIX_PUBLISHER_TITLE
# Without them it is a trial, which Windows installs in Developer Mode with
#   Add-AppxPackage -Register <output folder>\app\AppxManifest.xml
set -euo pipefail
[[ $# == 2 && -f "$1" && -d "$2" ]] || { sed -n '2,10p' "$0" >&2; exit 2; }
exe=$1 out=$2
repo=$(cd -- "$(dirname -- "$0")/.." && pwd)
agent=${NUBOLS_AGENT_DIR:-$repo/../nubols-agent}
name=${NUBOLS_MSIX_NAME:-Nubols.Trial}
title='Nubols (trial)'
if [[ -n "${NUBOLS_MSIX_NAME:-}" ]]; then
  title=Nubols
  : "${NUBOLS_MSIX_PUBLISHER:?is needed too}" "${NUBOLS_MSIX_PUBLISHER_TITLE:?is needed too}"
  # `tauri build` puts the C++ library inside; plain cargo needs it installed.
  ! grep -qai 'vcruntime140\.dll' "$exe" || { echo "$exe is not from 'tauri build'" >&2; exit 1; }
fi
app=$out/app
if [[ -e "$app" ]]; then
  [[ -f "$app/AppxManifest.xml" ]] || { echo "$app is not an earlier package" >&2; exit 1; }
  rm -rf -- "$app"
fi
sdk=$(ls -d "/mnt/c/Program Files (x86)/Windows Kits/10/bin/"*/x64/makeappx.exe 2>/dev/null | sort -V | tail -1)
sdk=${sdk%/makeappx.exe}
[[ -n "$sdk" ]] || { echo 'The Windows SDK (makeappx.exe) is needed.' >&2; exit 1; }

mkdir -p "$app/runtime/notices" "$app/Assets"
cp "$exe" "$app/Nubols.exe"
cp "$agent/nubols" "$agent/nubols.exe" "$app/runtime/"
cp -r "$agent/LICENSE" "$agent/THIRD_PARTY_NOTICES.md" "$agent/licenses" "$app/runtime/notices/"
cp "$repo"/src-tauri/icons/{Square44x44Logo,Square71x71Logo,Square150x150Logo,StoreLogo}.png "$app/Assets/"
python3 -I - "$repo" "$app/AppxManifest.xml" "$name" "${NUBOLS_MSIX_PUBLISHER:-CN=Nubols Trial}" "$title" "${NUBOLS_MSIX_PUBLISHER_TITLE:-Nubols}" <<'PY'
import json, pathlib, sys, time
from PIL import Image
from xml.sax.saxutils import escape
repo, target, name, publisher, title, publisher_title = sys.argv[1:]
version = json.loads(pathlib.Path(repo, "src-tauri/tauri.conf.json").read_text())["version"].split("-")[0]
# Windows keeps the installed files when the version is the same: a trial's grows
# every ten minutes. The Store wants a 0 there.
version += f".{int(time.time() - 1767225600) // 600}" if "trial" in title else ".0"
text = pathlib.Path(repo, "packaging/msix/AppxManifest.xml").read_text()
for key, value in {"NAME": name, "PUBLISHER": publisher, "VERSION": version, "TITLE": title, "PUBLISHER_TITLE": publisher_title}.items():
    text = text.replace(f"@{key}@", escape(value, {'"': "&quot;"}))
pathlib.Path(target).write_text(text)
# With these names Windows shows the logo by itself, not on a square: white, and
# dark for a light taskbar.
white = Image.open(pathlib.Path(repo, "src-tauri/icons/icon.png")).convert("RGBA")
dark = Image.new("RGBA", white.size, (16, 16, 16, 0))
dark.putalpha(white.getchannel("A"))
for size in (16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 256):
    for form, image in {"unplated": white, "lightunplated": dark}.items():
        name = f"Square44x44Logo.targetsize-{size}_altform-{form}.png"
        image.resize((size, size), Image.LANCZOS).save(pathlib.Path(target).parent / "Assets" / name)
PY
# The index Windows finds them with.
config=$out/priconfig.xml
"$sdk/makepri.exe" createconfig /o /cf "$(wslpath -w "$out")\\priconfig.xml" /dq en-US >/dev/null
sed -i '/<packaging>/,/<\/packaging>/d' "$config"
"$sdk/makepri.exe" new /o /pr "$(wslpath -w "$app")" /cf "$(wslpath -w "$config")" /mn "$(wslpath -w "$app/AppxManifest.xml")" /of "$(wslpath -w "$app")\\resources.pri" >/dev/null
rm "$config"
package=$out/$name.msix
"$sdk/makeappx.exe" pack /o /d "$(wslpath -w "$app")" /p "$(wslpath -w "$package")" | tr -d '\r' | tail -1
ls -lh "$package"
