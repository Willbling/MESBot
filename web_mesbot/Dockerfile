FROM node:22-bookworm-slim AS ui_build
WORKDIR /app
COPY management/package.json ./
RUN npm install --no-audit --no-fund
COPY management/ ./
RUN npm run build && mv dist/index.html dist/management.html
COPY plots.js ./
RUN ./node_modules/.bin/esbuild plots.js --bundle --format=esm --alias:@=./src --drop:console --minify --outfile=/plots.js

FROM nginx:stable-alpine
COPY --from=ui_build /app/dist/ /usr/share/nginx/html/
COPY --from=ui_build /plots.js /usr/share/nginx/html/
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=ui_build /app/src/assets/model/ /usr/share/nginx/html/icons/model/
COPY --from=ui_build /app/src/assets/datasource/ /usr/share/nginx/html/icons/datasource/
COPY --from=ui_build /app/src/assets/svg/menu/ /usr/share/nginx/html/icons/menu/
COPY --from=ui_build /app/src/assets/svg/gou_icon.svg /app/src/assets/svg/icon_error.svg /usr/share/nginx/html/icons/
COPY index.html app.js execution.js results.js workspace.js feedback.js feedback-options.js feedback.css styles.css /usr/share/nginx/html/
