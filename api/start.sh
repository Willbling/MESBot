#!/bin/sh
APP_PATH=/opt/sqlbot/app

/usr/local/bin/docker-entrypoint.sh postgres &
database_pid=$!
MAX_WAIT=120
WAIT_COUNT=0
echo "Waiting for PostgreSQL to complete crash recovery and accept connections (max ${MAX_WAIT}s)..."
until pg_isready -h 127.0.0.1 -p 5432 -U postgres -q; do
    if [ $WAIT_COUNT -ge $MAX_WAIT ]; then
        echo -e "\033[1;31mError: PostgreSQL failed to become ready within ${MAX_WAIT} seconds. Exiting to avoid hanging.\033[0m"
        exit 1
    fi
    sleep 2
    WAIT_COUNT=$((WAIT_COUNT + 2))
done
echo -e "\033[1;32mPostgreSQL is fully ready and accepting connections (took ${WAIT_COUNT}s).\033[0m"

cd $APP_PATH
uvicorn main:app --host 0.0.0.0 --port 8000 --workers 1 --proxy-headers --forwarded-allow-ips='*' &
api_pid=$!
shutdown() {
    trap - TERM INT
    kill -TERM "$api_pid" 2>/dev/null
    wait "$api_pid" 2>/dev/null
    kill -INT "$database_pid" 2>/dev/null
    wait "$database_pid"
}
trap 'shutdown; exit 0' TERM INT
wait "$api_pid"
status=$?
shutdown
exit "$status"
