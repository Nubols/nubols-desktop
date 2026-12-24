#!/usr/bin/env bash
set -euo pipefail

# Build and launch the real native Nubols Desktop app against sibling staging
# checkouts (../nubols-agent and ../nubols-frontend) with full native terminal
# and runtime support. Pass --build to produce a local portable/installer bundle
# via scripts/bundle-linux.sh instead of launching the dev window.
repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
parent="$(dirname "$repo")"
agent="${NUBOLS_AGENT_DIR:-$parent/nubols-agent}"
ui="${NUBOLS_UI_SOURCE:-$parent/nubols-frontend}"

export PATH="$HOME/.bun/bin:$HOME/.cargo/bin:$PATH"

build_bundle=0
target=""
for arg in "$@"; do
  case "$arg" in
    --build) build_bundle=1 ;;
    --windows) target="windows" ;;
    --linux) target="linux" ;;
    -h|--help)
      printf 'Usage: %s [--windows|--linux] [--build]\n' "$0"
      printf '  (default)  Build runtime if missing and launch the native Tauri Desktop app.\n'
      printf '             On WSL, opens natively on Windows via scripts/preview-staging.ps1.\n'
      printf '  --windows  Launch/build natively on Windows (WebView2 + ConPTY/WSL terminal).\n'
      printf '  --linux    Launch/build the Linux GTK Desktop app inside WSL/Linux.\n'
      printf '  --build    Build a local portable/installer bundle.\n'
      printf 'Env: NUBOLS_AGENT_DIR, NUBOLS_UI_SOURCE, NUBOLS_REBUILD_RUNTIME=1\n'
      exit 0
      ;;
    *)
      printf 'Unknown argument: %s\n' "$arg" >&2
      exit 2
      ;;
  esac
done

if [[ -z "$target" ]]; then
  if [[ "${NUBOLS_PREVIEW_LINUX:-0}" != 1 ]] && grep -qi microsoft /proc/version 2>/dev/null && command -v powershell.exe >/dev/null 2>&1; then
    target="windows"
  else
    target="linux"
  fi
fi

# The app joins the shared local runtime when one is already running, even one
# from an older build, and would then show the old runtime's behavior.
old_runtimes() {
  local pid
  for pid in $(pgrep -u "$(id -u)" -f -- '--internal-shared-runtime' || true); do
    [[ -e "/proc/$pid/exe" ]] && ! cmp -s "/proc/$pid/exe" "$agent/nubols" && printf '%s\n' "$pid"
  done
  return 0
}
if [[ -d /proc/self && -x "$agent/nubols" && "$build_bundle" == 0 ]]; then
  stale="$(old_runtimes)"
  if [[ -n "$stale" ]]; then
    printf 'A Nubols runtime from another build is running, so the preview would use it instead of staging.\n'
    answer=""
    if [[ -t 0 ]]; then
      read -r -p 'Stop it now? Replies in progress and its terminals end. [y/N] ' answer
    fi
    if [[ "$answer" == [yY]* ]]; then
      # shellcheck disable=SC2086
      kill $stale
      for _ in {1..50}; do [[ -z "$(old_runtimes)" ]] && break; sleep 0.1; done
      [[ -z "$(old_runtimes)" ]] || { printf 'It is still running; try again in a moment.\n' >&2; exit 1; }
    else
      printf 'Continuing with the old runtime.\n'
    fi
  fi
fi

# On Windows/WSL, open the real Windows native WebView2 app instead of a WSLg GTK window.
if [[ "$target" == "windows" ]]; then
  if ! command -v powershell.exe >/dev/null 2>&1; then
    printf 'powershell.exe not found; --windows requires WSL with Windows interop.\n' >&2
    exit 1
  fi
  ps_script="$(wslpath -w "$repo/scripts/preview-staging.ps1")"
  ps_args=(-NoProfile -ExecutionPolicy Bypass -File "$ps_script" -DesktopRepo "$repo" -UiRepo "$ui" -AgentRepo "$agent")
  [[ "$build_bundle" == 1 ]] && ps_args+=(-Build)
  [[ "${NUBOLS_REBUILD_RUNTIME:-0}" == 1 ]] && ps_args+=(-RebuildRuntime)
  [[ -n "${WSL_DISTRO_NAME:-}" ]] && ps_args+=(-Distro "$WSL_DISTRO_NAME")
  exec powershell.exe "${ps_args[@]}"
fi

if [[ ! -d "$agent" ]]; then
  printf 'Sibling nubols-agent checkout not found: %s\n' "$agent" >&2
  exit 1
fi
if [[ ! -d "$ui" ]]; then
  printf 'Sibling nubols-frontend checkout not found: %s\n' "$ui" >&2
  exit 1
fi

if [[ ! -x "$agent/nubols" || "${NUBOLS_REBUILD_RUNTIME:-0}" == 1 ]]; then
  make -C "$agent" -j"$(nproc 2>/dev/null || echo 2)" nubols
fi

cd "$repo"

if [[ "$build_bundle" == 1 ]]; then
  NUBOLS_SKIP_RUNTIME_BUILD=1 exec bash "$repo/scripts/bundle-linux.sh"
fi

# Launch the real native Desktop window (Tauri) with the live staging UI and
# staging nubols runtime, including the real native terminal.
export NUBOLS_UI_SOURCE="$ui"
export NUBOLS_DESKTOP_RUNTIME="$agent/nubols"
printf 'Staging preview:\n  UI:      %s (%s)\n  Runtime: %s (%s)\n  Desktop: %s (%s)\n' \
  "$ui" "$(git -C "$ui" rev-parse --abbrev-ref HEAD 2>/dev/null || echo '?')" \
  "$agent/nubols" "$(git -C "$agent" rev-parse --abbrev-ref HEAD 2>/dev/null || echo '?')" \
  "$repo" "$(git -C "$repo" rev-parse --abbrev-ref HEAD 2>/dev/null || echo '?')"
exec bun run desktop:dev:ui
