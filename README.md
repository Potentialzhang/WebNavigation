# 网页导航

一个轻量、无账户体系的个人网页导航站。前端和后端全部封装在同一个 Docker 容器中，宿主机只保留密码配置和持久化数据。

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
- 服务器开放一个端口，默认是 `5678`。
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
5. 等待 API 就绪后再返回成功。

浏览器访问：

```text
http://服务器IP:5678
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

默认容器端口为 `5678`，默认容器名为 `web-nav`。如果端口被占用，请修改 `docker-deploy.sh` 中的 `HOST_PORT`。

如果之前使用旧版本部署脚本，请将旧的 `.docker/config`、`.docker/data` 分别复制到新的 `docker-data/config`、`docker-data/data`。

## 常用操作

查看运行状态和日志：

```bash
docker ps --filter name=web-nav
docker logs -f web-nav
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

## 直接运行镜像

一般不需要手动执行。如果需要手动启动，必须挂载数据目录并提供配置文件：

```bash
docker run -d \
  --name web-nav \
  --restart unless-stopped \
  --env-file ./docker-data/config/nav.env \
  --env NAV_DATA_DIR=/data \
  --publish 5678:5678 \
  --volume "$(pwd)/docker-data/data:/data" \
  web-nav:latest
```
