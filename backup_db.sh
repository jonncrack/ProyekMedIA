#!/bin/zsh
# Respaldo seguro en caliente de proyekmedia.db usando sqlite3 .backup
# Conserva únicamente las últimas 10 copias en ./backups/

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DB_PATH="${PROYEKMEDIA_DB_PATH:-$SCRIPT_DIR/proyekmedia.db}"
BACKUP_DIR="${PROYEKMEDIA_BACKUP_DIR:-$SCRIPT_DIR/backups}"
MAX_BACKUPS=10

if [[ ! -f "$DB_PATH" ]]; then
  echo "Error: No se encontró la base de datos en $DB_PATH" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"

STAMP="$(date +"%Y%m%d_%H%M%S")"
DEST_FILE="$BACKUP_DIR/proyekmedia_${STAMP}.db"

# Evita colisiones si se ejecuta dos veces en el mismo segundo
if [[ -e "$DEST_FILE" ]]; then
  DEST_FILE="$BACKUP_DIR/proyekmedia_${STAMP}_$$.db"
fi

sqlite3 "$DB_PATH" ".timeout 10000" ".backup '$DEST_FILE'"

CHECK_RES="$(sqlite3 "file:${DEST_FILE}?immutable=1" "PRAGMA quick_check;" 2>/dev/null || true)"
if [[ "$CHECK_RES" != "ok" ]]; then
  echo "Error: El respaldo falló la verificación quick_check ($CHECK_RES)" >&2
  rm -f "$DEST_FILE" "${DEST_FILE}-shm" "${DEST_FILE}-wal"
  exit 1
fi

# Rotación: conservar solo las últimas 10 copias (por orden cronológico de archivo)
backups=("$BACKUP_DIR"/proyekmedia_*.db(NOn))
total=${#backups[@]}
if (( total > MAX_BACKUPS )); then
  for old_file in "${backups[@]:$MAX_BACKUPS}"; do
    rm -f "$old_file" "${old_file}-shm" "${old_file}-wal"
  done
fi

SIZE_KB="$(du -k "$DEST_FILE" | awk '{print $1}')"
KEPT_COUNT="$(ls -1 "$BACKUP_DIR"/proyekmedia_*.db 2>/dev/null | wc -l | tr -d ' ')"
echo "OK: Respaldo creado en $DEST_FILE (${SIZE_KB} KB). Copias retenidas: ${KEPT_COUNT}/${MAX_BACKUPS}."
