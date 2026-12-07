FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build:static

FROM nginxinc/nginx-unprivileged:stable-alpine
COPY --from=build /app/dist/client/ /usr/share/nginx/html/
EXPOSE 8080
