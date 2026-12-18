ARG SQLBOT_IMAGE=dataease/sqlbot@sha256:9f458e4c3236902f1d7a23f5edccdd7e3c6cf54ef645a5ef256f55b1c138e4b2
FROM $SQLBOT_IMAGE
WORKDIR /opt/sqlbot/app
# Do not let removed upstream Python packages leak into the running app.
RUN rm -rf /opt/sqlbot/app/apps /opt/sqlbot/app/common /opt/sqlbot/app/tests /opt/sqlbot/app/alembic /opt/sqlbot/app/templates /opt/sqlbot/app/locales
# Retain the runtime's static directory and Swagger assets for API documentation.
RUN rm -rf /opt/sqlbot/g2-ssr /opt/sqlbot/frontend/dist/assets /opt/sqlbot/frontend/dist/tinymce /opt/sqlbot/frontend/dist/tinymce-dataease-private /opt/sqlbot/frontend/dist/index.html
COPY main.py alembic.ini start.sh pyproject.toml ./
COPY apps/ ./apps/
COPY common/ ./common/
COPY templates/ ./templates/
COPY locales/ ./locales/
COPY alembic/ ./alembic/
ENV DEFAULT_PWD=123456 PYTHONDONTWRITEBYTECODE=1
ENTRYPOINT ["sh", "start.sh"]
