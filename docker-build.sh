#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
IMAGE_NAME="web-nav:latest"

echo "[1/1] 构建镜像：${IMAGE_NAME}"
docker build --tag "${IMAGE_NAME}" "${SCRIPT_DIR}"
echo "镜像构建完成：${IMAGE_NAME}"
