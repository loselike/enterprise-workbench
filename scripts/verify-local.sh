#!/bin/sh
set -eu

root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"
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
    docker compose --project-directory "$stage" --project-name "$project" "$@"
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
set +a

compose up -d --build --wait --wait-timeout 90
published=$(compose port app 8080)
case "$published" in
    127.0.0.1:[0-9]*) ;;
    *) printf 'Unexpected test listener %s\n' "$published" >&2; exit 1 ;;
esac
WB_TEST_BASE="http://$published" python3 deploy/verify.py --write
