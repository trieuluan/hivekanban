#!/usr/bin/env bash
set -e
# Cargo must see the app's build overrides. Save the caller's values for
# the dev server before sourcing .env. Unset and explicitly empty differ.
build_keys=(
  RUSTC_WRAPPER RUSTC_WORKSPACE_WRAPPER CARGO_BUILD_RUSTC_WRAPPER
  CARGO_BUILD_RUSTC_WORKSPACE_WRAPPER CARGO_TARGET_DIR CARGO_BUILD_TARGET_DIR
  CARGO_INCREMENTAL CARGO_BUILD_INCREMENTAL CARGO_CACHE_RUSTC_INFO
  RUSTFLAGS CARGO_ENCODED_RUSTFLAGS
  CARGO_BUILD_RUSTFLAGS SCCACHE_DIR SCCACHE_CACHE_SIZE
)
if [[ -f .env ]]; then
  before=()
  for key in "${build_keys[@]}"; do
    before+=("${!key+x}${!key-}")
  done
  set -a
  . ./.env
  set +a
  for i in "${!build_keys[@]}"; do
    key=${build_keys[i]}
    if [[ "${before[i]}" != "${!key+x}${!key-}" ]]; then
      export "HIVEKANBAN_DEV_RESTORE_$key=${before[i]}"
    fi
  done
fi
exec bash scripts/dev-isolated.sh pnpm --filter @vibe/desktop-electron run dev "$@"
