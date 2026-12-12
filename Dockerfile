FROM node:22-alpine

WORKDIR /app

ENV NODE_ENV=production
# V8 堆上限：小内存服务器上防止堆无节制膨胀（超出会 GC 而非 OOM 涨到 mem_limit）；可用 NODE_OPTIONS 覆盖
ENV NODE_OPTIONS=--max-old-space-size=128

# 安装依赖（分层缓存）；package-lock.json 已纳入版本控制，构建可复现
COPY package*.json ./
RUN npm ci --omit=dev

# 仅复制运行所需文件；.dockerignore 已排除 server/data、server/uploads、测试与内部配置，
# 令牌、密码哈希等运行时数据不会进入镜像层，数据统一由 compose 卷挂载。
COPY server ./server
COPY index.html admin.html styles.css admin.css script.js admin.js api.js auth.js comments.js growth.js play.js poster.js ./

# 数据/上传目录归属 node 用户（运行时由卷覆盖），容器以非 root 运行
RUN mkdir -p /app/server/data /app/server/uploads \
    && chown -R node:node /app

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health >/dev/null || exit 1

CMD ["node", "server/server.js"]
