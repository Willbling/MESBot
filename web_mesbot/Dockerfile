FROM node:22-bookworm-slim AS console_build
WORKDIR /app
COPY console/package.json ./
RUN npm install --no-audit --no-fund
COPY console/ ./
RUN npm run build
COPY plots.js ./
RUN ./node_modules/.bin/esbuild plots.js --bundle --format=esm --alias:@=./src --drop:console --minify --outfile=/plots.js

FROM nginx:stable-alpine
COPY --from=console_build /app/dist/ /usr/share/nginx/html/console/
COPY --from=console_build /plots.js /usr/share/nginx/html/
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=console_build /app/src/assets/model/ /usr/share/nginx/html/icons/model/
COPY --from=console_build /app/src/assets/datasource/ /usr/share/nginx/html/icons/datasource/
COPY --from=console_build /app/src/assets/svg/menu/ /usr/share/nginx/html/icons/menu/
COPY --from=console_build /app/src/assets/svg/gou_icon.svg /app/src/assets/svg/icon_error.svg /usr/share/nginx/html/icons/
COPY index.html app.js results.js workspace.js feedback.js feedback-options.js feedback.css styles.css /usr/share/nginx/html/
