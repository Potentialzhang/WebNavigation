#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
IMAGE_NAME="web-nav:latest"
CONTAINER_NAME="web-nav"
HOST_PORT="5678"
DEPLOY_DIR="${SCRIPT_DIR}/docker-data"
CONFIG_DIR="${DEPLOY_DIR}/config"
DATA_DIR="${DEPLOY_DIR}/data"
ENV_FILE="${CONFIG_DIR}/nav.env"

if ! command -v docker >/dev/null 2>&1; then
  echo "错误：未找到 docker，请先安装 Docker。" >&2
  exit 1
fi

if ! docker image inspect "${IMAGE_NAME}" >/dev/null 2>&1; then
  echo "未找到镜像 ${IMAGE_NAME}，先执行构建脚本。" >&2
  echo "  ./docker-build.sh" >&2
  exit 1
fi

mkdir -p "${CONFIG_DIR}" "${DATA_DIR}"

if [ ! -f "${ENV_FILE}" ]; then
  password="${NAV_PASSWORD:-}"
  if [ -z "${password}" ] && [ -t 0 ]; then
    read -r -s -p "请输入导航访问密码（留空则自动生成）：" password
    printf '\n'
  fi
  if [ -z "${password}" ]; then
    if ! command -v openssl >/dev/null 2>&1; then
      echo "错误：未配置 NAV_PASSWORD，且系统没有 openssl，无法自动生成密码。" >&2
      exit 1
    fi
    password="nav-$(openssl rand -hex 12)"
    generated_password=1
  else
    generated_password=0
  fi

  if ! command -v openssl >/dev/null 2>&1; then
    echo "错误：系统没有 openssl，无法生成会话密钥。" >&2
    exit 1
  fi
  secret_key="$(openssl rand -hex 32)"

  umask 077
  {
    printf 'NAV_PASSWORD=%s\n' "${password}"
    printf 'NAV_SECRET_KEY=%s\n' "${secret_key}"
  } > "${ENV_FILE}"

  echo "已创建本地配置：${ENV_FILE}"
  if [ "${generated_password}" -eq 1 ]; then
    echo "自动生成的访问密码：${password}"
    echo "请妥善保存该密码；后续可编辑 ${ENV_FILE} 更换。"
  fi
else
  echo "沿用已有配置：${ENV_FILE}"
fi

if docker container inspect "${CONTAINER_NAME}" >/dev/null 2>&1; then
  echo "停止旧容器：${CONTAINER_NAME}"
  docker rm --force "${CONTAINER_NAME}" >/dev/null
fi

echo "启动容器：${CONTAINER_NAME}"
docker run --detach \
  --name "${CONTAINER_NAME}" \
  --restart unless-stopped \
  --env-file "${ENV_FILE}" \
  --env NAV_DATA_DIR=/data \
  --publish "${HOST_PORT}:5678" \
  --volume "${DATA_DIR}:/data" \
  "${IMAGE_NAME}" >/dev/null

ready=0
for _ in $(seq 1 30); do
  if docker exec "${CONTAINER_NAME}" python -c \
    "import urllib.request; urllib.request.urlopen('http://127.0.0.1:5678/api/auth/status', timeout=1)" \
    >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done

if [ "${ready}" -ne 1 ]; then
  echo "错误：容器已启动，但 API 在 30 秒内未就绪。最近日志：" >&2
  docker logs --tail 50 "${CONTAINER_NAME}" >&2 || true
  exit 1
fi

echo "部署完成：http://127.0.0.1:${HOST_PORT}"
echo "配置目录：${CONFIG_DIR}"
echo "数据目录：${DATA_DIR}"
echo "查看日志：docker logs -f ${CONTAINER_NAME}"
