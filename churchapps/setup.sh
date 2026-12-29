#!/usr/bin/env bash
# Gets the pinned ChurchApps versions and applies our changes. Run inside Ubuntu (WSL2) with Node 24 on the PATH.
#   bash churchapps/setup.sh ~/churchapps
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
target="${1:?Give a new folder, for example ~/churchapps}"
mkdir -p "$target"
get() {
  local repo="$1" commit="$2" dir="$target/$1"
  [ ! -e "$dir" ] || { echo "$dir already exists. Use a new folder."; exit 1; }
  git init -q "$dir"
  git -C "$dir" remote add origin "https://github.com/ChurchApps/$repo.git"
  git -C "$dir" fetch -q --depth 1 origin "$commit"
  git -C "$dir" checkout -q FETCH_HEAD
  [ ! -f "$here/patches/$repo.patch" ] || git -C "$dir" apply "$here/patches/$repo.patch"
  echo "$repo ready"
}
pids=()
get Api d336b1a10719508b67fbba93028c30a3add2190d & pids+=($!)
get B1Admin 5fa37cefc59961a4012b8f8115329348dac55a8c & pids+=($!)
get B1App 61e25fe956eb033784ac5949d3525afa91081688 & pids+=($!)
for pid in "${pids[@]}"; do wait "$pid"; done
echo "Next: cd $target/Api && corepack enable && ./churchapps install admin && ./churchapps dev admin"
