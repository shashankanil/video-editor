#!/bin/sh
# Installs Workprint on a Linux computer, for agents there and for Macs that link to it.
#   curl -fsSL https://raw.githubusercontent.com/shashankanil/workprint/main/install.sh | sh -s -- [blender] [cuda] [--no-agents]
# Everything goes in ~/.local. Nothing needs root.
set -eu
repo=https://github.com/shashankanil/workprint
engines='' agents=yes
for arg in "$@"; do
  case $arg in
    blender|cuda) engines="$engines $arg" ;;
    --no-agents) agents=no ;;
    *) echo "install.sh knows blender, cuda and --no-agents, not $arg" >&2; exit 1 ;;
  esac
done
say() { printf '%s\n' "$*"; }
stop() { printf '%s\n' "$*" >&2; exit 1; }

[ "$(uname -s) $(uname -m)" = 'Linux x86_64' ] || stop "This is for Linux on x86_64. For a Mac, download the app: $repo/releases/latest"
command -v curl >/dev/null || stop 'This needs curl.'
command -v bwrap >/dev/null || stop 'This needs bubblewrap, which keeps scenes away from your files. Install it (Debian and Ubuntu: sudo apt install bubblewrap) and run this again.'
bwrap --ro-bind / / --unshare-all true 2>/dev/null || stop 'bubblewrap is installed, but this system does not let it make a sandbox. Workprint will not run scenes without one. On Ubuntu 24.04, installing the apparmor-profiles package and enabling its bwrap-userns-restrict profile allows it.'

work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
if [ -n "${WORKPRINT_BINARY:-}" ]; then
  cp "$WORKPRINT_BINARY" "$work/workprint"
else
  say 'Downloading Workprint'
  from=$repo/releases/latest/download/workprint-linux-x86_64
  curl -fsSL -o "$work/workprint" "$from"
  curl -fsSL -o "$work/sum" "$from.sha256"
  [ "$(cut -d' ' -f1 "$work/sum")" = "$(sha256sum "$work/workprint" | cut -d' ' -f1)" ] || stop 'The download does not match its checksum. Nothing was installed.'
fi
chmod 755 "$work/workprint"
new=$("$work/workprint" --version)
bin=$HOME/.local/bin
mkdir -p "$bin"
# A new file, moved into place: a running copy keeps its own until it restarts.
cp "$work/workprint" "$bin/.workprint.new"; mv -f "$bin/.workprint.new" "$bin/workprint"

# shellcheck disable=SC2086
"$bin/workprint" setup $engines
browser=$(find "${XDG_DATA_HOME:-$HOME/.local/share}/workprint/tools" -name chrome-headless-shell -type f 2>/dev/null | head -n 1)
if [ -n "$browser" ]; then
  missing=$(ldd "$browser" 2>/dev/null | awk '/not found/ { print $1 }' | sort -u | tr '\n' ' ')
  [ -z "$missing" ] || say "Pictures can't be drawn until these libraries are installed: $missing" \
    'On Debian and Ubuntu: sudo apt install libnss3 libatk-bridge2.0-0 libxcomposite1 libxdamage1 libxrandr2 libgbm1 libxkbcommon0 libasound2t64'
fi

# Keep it running where systemd looks after a user's programs. Elsewhere, agents start it when they need it.
if systemctl --user show-environment >/dev/null 2>&1; then
  units=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
  mkdir -p "$units"
  if [ ! -e "$units/workprint.service" ]; then
    cat > "$units/workprint.service" <<'UNIT'
[Unit]
Description=Workprint, a video editor for AI agents

[Service]
ExecStart=%h/.local/bin/workprint serve
Restart=on-failure

[Install]
WantedBy=default.target
UNIT
  fi
  systemctl --user daemon-reload
  systemctl --user enable --quiet workprint
  systemctl --user restart workprint
  # Without this, it stops when you log out.
  loginctl enable-linger 2>/dev/null || say 'It stops when you log out of this computer. To keep it running: sudo loginctl enable-linger "$USER"'
fi
[ "$agents" = no ] || "$bin/workprint" connect
say "Workprint $new is ready."
case :$PATH: in *:$bin:*) ;; *) say "Add $bin to your PATH to use the workprint command yourself." ;; esac
