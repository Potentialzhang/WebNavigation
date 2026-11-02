# 网页导航

一个轻量、无账户体系的个人网页导航站。Nginx、前端和 Python 后端封装在同一个 Docker 容器中，宿主机只保留密码配置和持久化数据。

## 功能介绍

- **密码登录**：整站使用一个访问密码，不需要注册、用户名或账户管理。
- **书签管理**：添加、编辑、删除书签；支持标题、描述、分类、自定义缩略图和本地图片上传。
- **自动获取网站信息**：输入网址后自动获取网页标题、描述和 favicon。
- **分类管理**：创建、编辑、删除分类，支持 Emoji 图标和拖拽排序。
- **多种浏览方式**：卡片网格模式和按点击次数展示权重的星云模式。
- **搜索与排序**：按标题、网址、描述搜索，支持书签拖拽排序。
- **主题与布局**：支持浅色/深色主题、缩略图模式和自适应/固定列数。
- **数据备份**：网页内支持 JSON 导入导出，项目另提供本地目录备份脚本。
- **安全保护**：API 默认要求登录，写操作带 CSRF 校验，登录失败有基础频率限制。

## 部署前提

- 已安装 Docker。
- 服务器开放一个端口，默认是 `80`（容器内部为 `5678`）。
- 不需要安装 Nginx、systemd、Python 或其他运行时依赖。

## 一键部署

在项目目录执行：

```bash
chmod +x docker-build.sh docker-deploy.sh docker-backup.sh
./docker-build.sh
./docker-deploy.sh
```

部署脚本会自动：

1. 创建 `docker-data/config/nav.env`；
2. 创建 `docker-data/data/` 数据目录；
3. 首次运行时提示设置密码；
4. 启动名为 `web-nav` 的容器；
5. 等待完整 HTTP 链路就绪后再返回成功，启动失败时自动恢复旧容器。

浏览器访问：

```text
http://服务器IP
```

如果不想交互输入密码，可以：

```bash
NAV_PASSWORD='请替换为复杂密码' ./docker-deploy.sh
```

如果没有提供密码且当前不是交互终端，脚本会自动生成随机密码并打印出来。

## 宿主机保留内容

运行时只需要保留以下目录，其他内容都已经打包进镜像：

```text
docker-data/
├── config/
│   └── nav.env       # 密码和会话密钥
└── data/
    └── data.json     # 书签、分类、设置
```

`docker-deploy.sh` 不会覆盖已有的 `nav.env` 或 `data.json`。删除并重新构建镜像也不会影响这两个目录。

默认容器端口为 `5678`，宿主机端口为 `80`，容器名为 `web-nav`。可以通过环境变量覆盖部署参数，例如：

```bash
NAV_HOST_PORT=8080 ./docker-deploy.sh
```

其他部署参数包括 `NAV_IMAGE`（默认 `web-nav:latest`）、`NAV_CONTAINER`（默认 `web-nav`）和 `NAV_DEPLOY_DIR`（配置和数据的父目录，默认项目内的 `docker-data`，请使用绝对路径）。

如果之前使用旧版本部署脚本，请将旧的 `.docker/config`、`.docker/data` 分别复制到新的 `docker-data/config`、`docker-data/data`。

## 常用操作

查看运行状态和日志：

```bash
docker ps --filter name=web-nav
docker logs -f web-nav
docker inspect --format '{{.State.Health.Status}}' web-nav
```

重启容器：

```bash
docker restart web-nav
```

停止并删除容器（不会删除本地数据）：

```bash
docker rm -f web-nav
```

重新部署：

```bash
./docker-build.sh
./docker-deploy.sh
```

## 备份与迁移

执行：

```bash
./docker-backup.sh
```

脚本会将 `docker-data/config` 和 `docker-data/data` 打包到 `docker-backups/`。迁移到新机器时：

1. 复制项目代码到新机器；
2. 将备份中的 `docker-data/` 恢复到项目目录；
3. 执行 `./docker-build.sh` 和 `./docker-deploy.sh`；
4. 保留原来的 `docker-data/config/nav.env`，不要重新生成密码配置。

不要将 `docker-data/` 或 `docker-backups/` 提交到公开仓库。

## 配置说明

`docker-data/config/nav.env` 默认只包含两个配置项：

```dotenv
NAV_PASSWORD=访问密码
NAV_SECRET_KEY=会话签名密钥
```

首次部署由脚本自动生成。修改密码后重新部署容器即可：

```bash
./docker-deploy.sh
```

## 慢连接防护与故障恢复

公网请求先进入容器内的 Nginx；Gunicorn 只监听 `127.0.0.1:5679`，避免不完整请求直接占用 Python 线程。

- 请求头读取超时为 10 秒，请求体两次读取之间的超时为 10 秒。Nginx 完整缓冲请求体后再转发给后端，支持普通请求和分块上传。
- 单次请求体上限为 64 MiB（包括图片和 JSON 导入），超过返回 HTTP 413；空闲 keep-alive 连接保留 5 秒。
- `/healthz` 检查经过 Nginx、Gunicorn 和 Flask 的完整 HTTP 链路，不需要登录，也不返回业务数据。
- 容器启动进程每隔 10 秒检查一次健康状态，每次最长等待 2 秒；连续失败 3 次或任一服务进程退出后，终止容器，由 `--restart unless-stopped` 自动重启。另有 Docker `HEALTHCHECK` 显示健康状态；健康状态本身不会触发 Docker 重启。
- 保留单个 Gunicorn worker 和 4 个线程，确保现有进程内 JSON 写锁仍然有效。仅调整 Gunicorn 的 `timeout` 不能可靠限制线程内的客户端读取等待。
- 部署脚本将容器日志限制为每份 10 MiB、最多 3 份，并保留旧容器直至新版本通过 HTTP 就绪检查。

调整连接超时或上传上限时修改 `nginx.conf` 并重新构建镜像。直接执行 `python server.py` 仅适合本地开发，不包含上述容器防护。

## 回归测试

测试仅需要宿主机的 Docker 和 Python 3 标准库，会创建隔离容器及临时数据目录，不访问生产数据：

```bash
./docker-build.sh
python3 -m unittest discover -s tests -v
```

可以用 `NAV_TEST_IMAGE=web-nav:其他标签` 指定待测镜像。测试包含登录与 CSRF、大图片书签读写、上传大小限制、32 个慢连接并发下的响应与超时关闭、部署失败回滚，以及冻结后端后的容器自动恢复，运行约一分钟。

## 直接运行镜像

一般不需要手动执行。如果需要手动启动，必须挂载数据目录并提供配置文件：

```bash
docker run -d \
  --name web-nav \
  --restart unless-stopped \
  --env-file ./docker-data/config/nav.env \
  --env NAV_DATA_DIR=/data \
  --publish 80:5678 \
  --volume "$(pwd)/docker-data/data:/data" \
  web-nav:latest
```
