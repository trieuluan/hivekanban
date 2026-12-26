#!/bin/sh
# Build only the Linux binaries for the local Docker daemon.
set -eu
case "$(docker info --format '{{.Architecture}}')" in
  aarch64|arm64) arch=arm64 ;;
  x86_64|amd64) arch=x64 ;;
  *) echo 'Unsupported architecture' >&2; exit 1 ;;
esac
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
cd "$dir"
pkg=$(npm pack --ignore-scripts --silent "@openai/codex@0.180.0-linux-$arch")
tar -xzf "$pkg"
cp package/vendor/*/bin/codex package/vendor/*/bin/codex-code-mode-host package/vendor/*/codex-path/rg .
printf '%s\n' '*' '!codex' '!rg' '!codex-code-mode-host' >.dockerignore
cat >Dockerfile <<'DOCKER'
FROM node@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
COPY codex rg codex-code-mode-host /usr/local/bin/
DOCKER
id=$(docker build --network=none -q .)
docker run --rm --network=none "$id" codex --version
printf 'export HIVEDECK_CODEX_IMAGE=%s\n' "$id"
