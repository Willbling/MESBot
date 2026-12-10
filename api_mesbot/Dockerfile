ARG SQLBOT_IMAGE=dataease/sqlbot@sha256:9f458e4c3236902f1d7a23f5edccdd7e3c6cf54ef645a5ef256f55b1c138e4b2
FROM $SQLBOT_IMAGE
WORKDIR /opt/sqlbot/app
COPY api_sqlbot/main.py api_sqlbot/alembic.ini ./
COPY api_sqlbot/apps/ ./apps/
COPY api_sqlbot/common/ ./common/
COPY api_sqlbot/templates/ ./templates/
COPY api_sqlbot/locales/ ./locales/
COPY api_sqlbot/alembic/ ./alembic/
COPY api_mesbot/*.py ./api_mesbot/
ENV SQLBOT_EXTENSION_ROUTER=api_mesbot.routes \
    DEFAULT_PWD=123456
