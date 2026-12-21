# 基础镜像可替换：国内 NAS 用 docker.m.daocloud.io，海外用默认 docker.io
ARG BASE_IMAGE=node:24-bookworm-slim

FROM ${BASE_IMAGE}
ENV NODE_ENV=production TZ=Asia/Shanghai
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY adapter ./adapter
COPY init ./init
COPY src ./src
COPY public ./public
COPY schema.sql seed.sql server.js ./
COPY migrations ./migrations
RUN mkdir -p /data /backups
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8787/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "server.js"]