#!/bin/sh
set -eu
mkdir -p .local
if [ ! -f .local/app.ini ]; then
  cp app.ini .local/app.ini
fi
exec gitea --work-path "$PWD/.local" --config "$PWD/.local/app.ini" web
