#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_DIR="${SCRIPT_DIR}/docker-data"
BACKUP_DIR="${SCRIPT_DIR}/docker-backups"
STAMP="$(date +%Y%m%d-%H%M%S)"
ARCHIVE="${BACKUP_DIR}/web-nav-${STAMP}.tar.gz"

if [ ! -d "${DEPLOY_DIR}/config" ] || [ ! -d "${DEPLOY_DIR}/data" ]; then
  echo "错误：未找到部署目录 ${DEPLOY_DIR}/config 或 ${DEPLOY_DIR}/data。" >&2
  exit 1
fi

mkdir -p "${BACKUP_DIR}"
tar -czf "${ARCHIVE}" -C "${DEPLOY_DIR}" config data
chmod 600 "${ARCHIVE}"
echo "备份完成：${ARCHIVE}"
