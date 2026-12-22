# 🐳 Docker 部署指南 — 猫咪图鉴

## 前置要求

- 服务器已安装 [Docker](https://docs.docker.com/engine/install/)（20.10+）
- 已安装 [Docker Compose](https://docs.docker.com/compose/install/)（v2+）
- 防火墙已开放配置的端口（默认 3000）

## 快速开始

```bash
# 1. 克隆项目（如果还没有）
cd cat-showcase

# 2. 复制并编辑环境变量
cp .env.example .env
nano .env    # 修改 ADMIN_PASSWORD；反向代理后部署时设置 TRUST_PROXY=1

# 3. Linux 宿主机首次部署/升级前，把数据目录交给容器内的 node 用户（uid 1000）
sudo mkdir -p server/data server/uploads
sudo chown -R 1000:1000 server/data server/uploads

# 4. 构建并启动
docker compose up -d --build

# 5. 查看日志确认启动
docker compose logs -f

# 6. 访问 http://服务器IP:3000
```

## 默认管理员

| 字段 | 值 |
|------|-----|
| 用户名 | `admin` |
| 密码 | 由 `.env` 中的 `ADMIN_PASSWORD` 决定（无默认值；未设置时服务拒绝启动并创建管理员） |

> ⚠️ **首次登录必须修改初始密码。** 系统会强制打开改密窗口，完成前无法调用管理接口。

## 常用命令

```bash
docker compose up -d --build   # 构建并启动
docker compose logs -f         # 查看日志
docker compose ps              # 查看状态
docker compose restart         # 重启
docker compose down            # 停止并删除容器
docker compose down -v         # 停止并删除容器+数据卷（⚠️数据会丢失）
```

## 数据持久化

项目使用 JSON 文件存储数据，通过 Docker volume 挂载到宿主机：

| 挂载路径 | 内容 | 说明 |
|---------|------|------|
| `./server/data` | `cats.json` `users.json` `comments.json` `tokens.json` | 核心数据 |
| `./server/uploads` | 用户上传的图片 | 媒体文件 |

> 容器以非 root 的 `node` 用户（uid 1000）运行，根文件系统只读。宿主机目录所有者必须是 uid 1000：
> `sudo chown -R 1000:1000 server/data server/uploads`。

重启或重建容器后数据**不会丢失**。

## 备份数据

```bash
# 备份
tar -czf cat-backup-$(date +%Y%m%d).tar.gz server/data server/uploads

# 恢复
tar -xzf cat-backup-20240601.tar.gz
docker compose restart
```

建议设置 cron 定时备份：
```bash
# 每天凌晨 3 点备份
0 3 * * * cd /path/to/cat-showcase && tar -czf backups/cat-$(date +\%Y\%m\%d).tar.gz server/data server/uploads
```

## Nginx 反向代理（推荐）

```nginx
server {
    listen 80;
    server_name your-domain.com;

    # 上传大小限制
    client_max_body_size 10m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

配置 HTTPS：
```bash
sudo apt install certbot python3-certbot-nginx
sudo certbot --nginx -d your-domain.com
```

## 生产安全建议

1. **必须设置强 `ADMIN_PASSWORD`** — 未设置时服务拒绝创建管理员账号
2. **启用 HTTPS** — 使用 Let's Encrypt + Certbot；容器只在 HTTPS 下下发 HSTS
3. **反向代理后设置 `TRUST_PROXY=1`** — 否则限流取不到真实客户端 IP；代理必须用真实客户端地址覆盖 `X-Forwarded-For`（如 `proxy_set_header X-Forwarded-For $remote_addr;`），应用端口仅绑定 `127.0.0.1` 或由防火墙禁止绕过代理直连，否则可伪造 XFF 绕过限流
4. **令牌默认 7 天过期**（`TOKEN_TTL_MS`），改密/重置密码/登出会立即撤销
5. **单实例部署** — 限流为进程内实现；JSON 数据写入已加文件锁（跨进程串行）并原子落盘，多副本仍建议改用 Redis/SQLite 等共享存储与共享限流
6. **不要提交 `.env`** — 已在 `.gitignore` 中排除
7. **定期备份** — `server/data` 和 `server/uploads`
8. **上传图片会重编码** — 服务端校验魔数、限制像素尺寸并统一输出 WebP，不保留原始上传字节
9. **列表默认分页** — 猫咪和用户列表默认每页 100 条，可通过 `limit` / `offset` 分页读取
10. **限制管理后台访问** — 应用只在管理员登录后返回 `/admin` 页面（登录时下发 HttpOnly 门禁 Cookie，未登录访问会跳回首页）；建议叠加 Nginx IP 白名单：
   ```nginx
   location /admin {
       allow 你的IP;
       deny all;
   }
   ```
   升级后管理员需重新登录一次，才能获取新的门禁 Cookie。

## 常见问题

### 端口被占用
```bash
# 修改 .env 中的 APP_PORT 为其他端口，如 8080
APP_PORT=8080
docker compose up -d --build
```

### 数据丢失
确认 `docker-compose.yml` 中 volumes 配置正确：
```bash
docker compose config | grep -A2 volumes
```

### 管理员无法登录
检查数据目录权限，确保容器有读写权限：
```bash
chmod -R 755 server/data server/uploads
```

### 容器启动失败
```bash
# 查看完整日志
docker compose logs cat-app

# 常见原因：端口冲突、目录权限不足、.env 格式错误
```

## 更新部署

```bash
git pull
docker compose up -d --build
# 数据由 volume 保留，不会丢失
```
