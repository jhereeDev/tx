#!/usr/bin/env bash
# Build on Linux/WSL using installed Rust, or the optional project-private toolchain.
set -euo pipefail
project_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$project_root"
ax_cargo=cargo
if [[ -x "$project_root/.tools/cargo/bin/cargo" && -d "$project_root/.tools/rustup" ]]; then
  export RUSTUP_HOME="$project_root/.tools/rustup"
  export CARGO_HOME="$project_root/.tools/cargo"
  ax_cargo="$CARGO_HOME/bin/cargo"
fi
# Native C dependencies also need musl headers; no machine-wide installation is performed.
if [[ -x "$project_root/.tools/musl-sysroot/usr/bin/musl-gcc" ]]; then
  export CC_x86_64_unknown_linux_musl="$project_root/.tools/musl-sysroot/usr/bin/musl-gcc"
fi
if [[ ! -x "${CC_x86_64_unknown_linux_musl:-}" ]] && ! command -v musl-gcc >/dev/null 2>&1 && ! command -v x86_64-linux-musl-gcc >/dev/null 2>&1; then
  echo "Not built: the musl C compiler is missing. On Ubuntu the package is musl-tools. On Arch the package is musl." >&2
  exit 1
fi
# With a commit, it is built from a clone of its own and says which commit it is. The Windows build takes only that.
# Without one, it is built from this folder as it is, for development.
source_root="$project_root" stamp=none
if [[ $# -gt 0 ]]; then
  source_root="${XDG_CACHE_HOME:-$HOME/.cache}/tx-helper-build/source"
  mkdir -p "$(dirname "$source_root")"
  exec 9>"$(dirname "$source_root")/lock"
  flock -n 9 || { echo "Not built: another helper build is running." >&2; exit 1; }
  commit="$(git rev-parse --verify --quiet "$1^{commit}")" || { echo "Not built: this checkout does not know the commit $1. Fetch it first." >&2; exit 1; }
  rm -rf -- "$source_root"
  git clone --quiet --no-checkout --shared "$project_root" "$source_root"
  git -C "$source_root" -c core.autocrlf=false checkout --quiet --detach "$commit"
  stamp="$commit"
fi
export TX_BUILD_STAMP="tx-commit:$stamp"
RUSTFLAGS='-C target-feature=+crt-static' "$ax_cargo" build \
  --manifest-path "$source_root/src-tauri/Cargo.toml" --release --locked --no-default-features \
  --features bridge --bin lean-ide-bridge --target x86_64-unknown-linux-musl --target-dir src-tauri/target
if [[ "$stamp" != none ]] && { [[ "$(git -C "$source_root" rev-parse HEAD)" != "$stamp" ]] || [[ -n "$(git -C "$source_root" status --porcelain --untracked-files=all)" ]]; }; then
  echo "Not built: the source changed during the build." >&2; exit 1
fi
mkdir -p src-tauri/resources
install -m 755 src-tauri/target/x86_64-unknown-linux-musl/release/lean-ide-bridge src-tauri/resources/lean-ide-bridge
echo "Built src-tauri/resources/lean-ide-bridge from ${stamp/#none/this folder, not for a release}"
