FROM node:22-alpine

WORKDIR /app

ENV NODE_ENV=production

# 安装依赖（分层缓存）
COPY package*.json ./
RUN npm ci --omit=dev

# 仅复制运行所需文件；.dockerignore 已排除 server/data、server/uploads、测试与内部配置，
# 令牌、密码哈希等运行时数据不会进入镜像层，数据统一由 compose 卷挂载。
COPY server ./server
COPY index.html admin.html styles.css admin.css script.js admin.js api.js auth.js comments.js growth.js poster.js ./

# 确保数据/上传目录存在（运行时由卷覆盖）
RUN mkdir -p /app/server/data /app/server/uploads

EXPOSE 3000

CMD ["npm", "start"]
