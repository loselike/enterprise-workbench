#!/bin/sh
set -eu

root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"
case "${1-}" in
    --openim) openim=1 ;;
    "") openim=0 ;;
    *) printf 'Usage: %s [--openim]\n' "$0" >&2; exit 2 ;;
esac
go vet ./...
go test ./...

case "$(docker info --format '{{.Architecture}}')" in
    aarch64|arm64) arch=arm64 ;;
    x86_64|amd64) arch=amd64 ;;
    *) printf 'Unsupported Docker architecture\n' >&2; exit 1 ;;
esac

scratch=$(mktemp -d "$root/.workbench-check.XXXXXXXX")
project="enterprise-workbench-check-$(openssl rand -hex 4)"
stage="$scratch/stage"
compose() {
    if [ "$openim" = 1 ]; then
        docker compose --project-directory "$stage" --project-name "$project" -f "$stage/compose.yaml" -f "$stage/compose.openim.yaml" "$@"
    else
        docker compose --project-directory "$stage" --project-name "$project" "$@"
    fi
}
cleanup() {
    if [ -f "$stage/.env" ]; then
        compose down --volumes --remove-orphans >/dev/null 2>&1 || :
    fi
    rm -rf "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

WB_BUILD_ARCH="$arch" ./deploy/package.sh "$scratch/workbench.tar.gz"
mkdir "$stage"
tar -xzf "$scratch/workbench.tar.gz" -C "$stage"
"$stage/deploy/init-demo-env.sh"
set -a
. "$stage/.env"
WB_PORT=0
if [ "$openim" = 1 ]; then
    WB_OPENIM_SECRET=$(openssl rand -hex 32)
    WB_OPENIM_MONGO_PASSWORD=$(openssl rand -hex 24)
    WB_OPENIM_REDIS_PASSWORD=$(openssl rand -hex 24)
fi
set +a

if [ "$openim" = 1 ]; then
    compose up -d --build --wait --wait-timeout 180
else
    compose up -d --build --wait --wait-timeout 90
fi
published=$(compose port app 8080)
case "$published" in
    127.0.0.1:[0-9]*) ;;
    *) printf 'Unexpected test listener %s\n' "$published" >&2; exit 1 ;;
esac
WB_TEST_BASE="http://$published" python3 deploy/verify.py --write
if [ "$openim" = 1 ]; then
    WB_TEST_BASE="http://$published" python3 deploy/openim/verify.py
    compose stop openim
    WB_TEST_BASE="http://$published" python3 deploy/openim/verify.py --fallback
fi
