# ---- 建置階段 ----
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# ---- 執行階段 ----
# 伺服器已經被打包成單一檔案，執行期只需要 ws 一個相依套件
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server
EXPOSE 8787
ENV PORT=8787
CMD ["node", "dist-server/index.mjs"]
