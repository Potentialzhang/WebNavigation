#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
IMAGE_NAME="${NAV_IMAGE:-web-nav:latest}"
CONTAINER_NAME="${NAV_CONTAINER:-web-nav}"
HOST_PORT="${NAV_HOST_PORT:-80}"
DEPLOY_DIR="${NAV_DEPLOY_DIR:-${SCRIPT_DIR}/docker-data}"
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

PREVIOUS_NAME="${CONTAINER_NAME}-previous-$(date +%s)"
has_previous=0

rollback() {
  trap - ERR INT TERM
  echo "部署失败，清理新容器并恢复旧容器。" >&2
  docker rm --force "${CONTAINER_NAME}" >/dev/null 2>&1 || true
  if [ "${has_previous}" -eq 1 ]; then
    docker rename "${PREVIOUS_NAME}" "${CONTAINER_NAME}"
    docker start "${CONTAINER_NAME}" >/dev/null
  fi
  exit 1
}

if docker container inspect "${CONTAINER_NAME}" >/dev/null 2>&1; then
  echo "保留旧容器以便失败回滚：${CONTAINER_NAME}"
  docker rename "${CONTAINER_NAME}" "${PREVIOUS_NAME}"
  has_previous=1
fi
trap rollback ERR INT TERM
if [ "${has_previous}" -eq 1 ]; then
  docker stop --timeout 15 "${PREVIOUS_NAME}" >/dev/null
fi

echo "启动容器：${CONTAINER_NAME}"
docker run --detach \
  --name "${CONTAINER_NAME}" \
  --restart unless-stopped \
  --log-opt max-size=10m \
  --log-opt max-file=3 \
  --env-file "${ENV_FILE}" \
  --env NAV_DATA_DIR=/data \
  --publish "${HOST_PORT}:5678" \
  --volume "${DATA_DIR}:/data" \
  "${IMAGE_NAME}" >/dev/null

ready=0
for _ in $(seq 1 30); do
  if docker exec "${CONTAINER_NAME}" python /app/container_entrypoint.py --check \
    >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done

if [ "${ready}" -ne 1 ]; then
  echo "错误：容器未通过 HTTP 就绪检查。最近日志：" >&2
  docker logs --tail 50 "${CONTAINER_NAME}" >&2 || true
  rollback
fi

trap - ERR INT TERM
if [ "${has_previous}" -eq 1 ]; then
  docker rm "${PREVIOUS_NAME}" >/dev/null
fi

echo "部署完成：http://127.0.0.1:${HOST_PORT}"
echo "配置目录：${CONFIG_DIR}"
echo "数据目录：${DATA_DIR}"
echo "查看日志：docker logs -f ${CONTAINER_NAME}"
