FROM nginx:stable-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=sqlbot_assets /model/ /usr/share/nginx/html/icons/model/
COPY --from=sqlbot_assets /datasource/ /usr/share/nginx/html/icons/datasource/
COPY --from=sqlbot_assets /svg/menu/ /usr/share/nginx/html/icons/menu/
COPY index.html app.js workspace.js styles.css /usr/share/nginx/html/
