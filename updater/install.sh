#!/usr/bin/env bash
# Install or update the live copy in ~/fluxer-updater. Keeps an existing config.env.
# The live copy is separate so switching git branches never affects the nightly run.
set -euo pipefail
src="$(cd "$(dirname "$0")" && pwd)"
dest="$HOME/fluxer-updater"
units="$HOME/.config/systemd/user"

python3 -c 'import ast, sys; ast.parse(open(sys.argv[1], encoding="utf-8").read())' "$src/fluxer_update.py"
mkdir -p "$dest" "$units"
install -m 755 "$src/fluxer_update.py" "$dest/fluxer_update.py"
if [ ! -e "$dest/config.env" ]; then
  install -m 600 "$src/config.env.example" "$dest/config.env"
  echo "Created $dest/config.env: fill in WEBHOOK_URL"
fi
install -m 644 "$src/systemd/fluxer-updater.service" "$src/systemd/fluxer-updater.timer" "$units/"
systemctl --user daemon-reload
echo "Installed. Turn on nightly updates with:"
echo "  systemctl --user enable --now fluxer-updater.timer"
