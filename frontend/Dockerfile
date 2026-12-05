ARG SQLBOT_IMAGE=dataease/sqlbot@sha256:9f458e4c3236902f1d7a23f5edccdd7e3c6cf54ef645a5ef256f55b1c138e4b2
FROM ${SQLBOT_IMAGE} AS distribution

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json ./
RUN npm install --no-audit --no-fund
COPY . .
RUN npm run build

FROM nginx:stable-alpine AS server
COPY mesbot.nginx.conf /etc/nginx/conf.d/default.conf

FROM server AS release
COPY --from=distribution /opt/sqlbot/frontend/dist/ /usr/share/nginx/html/

FROM server AS source
COPY --from=build /app/dist/ /usr/share/nginx/html/
