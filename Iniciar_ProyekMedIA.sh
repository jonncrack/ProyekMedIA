#!/bin/zsh
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH}"
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR" || exit 1

mkdir -p "$DIR/scratch"
LAUNCH_LOG="$DIR/scratch/launcher.log"
echo "[$(date '+%Y-%m-%d %H:%M:%S')] Invocando Iniciar_ProyekMedIA.sh (instancia única) desde $DIR" >> "$LAUNCH_LOG"

exec python3 "$DIR/launch_proyekmedia.py" "$@" >> "$LAUNCH_LOG" 2>&1
