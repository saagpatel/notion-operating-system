#!/usr/bin/env bash
set -euo pipefail

repo_root="$(git rev-parse --show-toplevel)"
primary_root="$(git worktree list --porcelain | awk '/^worktree / {print substr($0, 10); exit}')"

if [[ -z "$primary_root" || "$repo_root" == "$primary_root" ]]; then
  exit 0
fi

link_shared_path() {
  local name="$1"
  local source_path="$primary_root/$name"
  local target_path="$repo_root/$name"

  if [[ ! -e "$source_path" ]]; then
    return 0
  fi

  if [[ -L "$target_path" ]]; then
    local current_target
    current_target="$(readlink "$target_path")"
    if [[ "$current_target" == "$source_path" ]]; then
      return 0
    fi
  fi

  if [[ -e "$target_path" ]]; then
    echo "bootstrap-worktree-runtime: skipping existing $target_path" >&2
    return 0
  fi

  ln -s "$source_path" "$target_path"
}

link_shared_path ".env"

# A copy, never a link: npm install or npm ci in this worktree would work
# through a link and empty node_modules in the main checkout.
copy_node_modules() {
  local source_path="$primary_root/node_modules"
  local target_path="$repo_root/node_modules"
  local partial_path="$target_path.partial"

  if [[ -L "$target_path" ]]; then
    echo "bootstrap-worktree-runtime: $target_path is a link. Do not run npm install or npm ci here." >&2
    echo "To replace it, remove only the link (no slash at the end), then run this script again:" >&2
    echo "  unlink \"$target_path\"" >&2
    return 1
  fi

  if [[ ! -d "$source_path" ]]; then
    return 0
  fi

  if [[ -e "$target_path" ]]; then
    echo "bootstrap-worktree-runtime: skipping existing $target_path" >&2
    return 0
  fi

  # -c shares the disk space until a file changes; not every system has it.
  # -H copies the folder itself if the main checkout's own path is a link.
  rm -rf "$partial_path"
  if ! cp -c -R -H "$source_path" "$partial_path" 2>/dev/null; then
    rm -rf "$partial_path"
    if ! cp -R -H "$source_path" "$partial_path"; then
      rm -rf "$partial_path"
      echo "bootstrap-worktree-runtime: could not copy $source_path" >&2
      return 1
    fi
  fi
  mv "$partial_path" "$target_path"
}

copy_node_modules
