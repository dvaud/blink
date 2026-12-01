#!/usr/bin/env bash
# Checks that Cargo.toml, Cargo.lock and package.json all carry the version of a release tag.
#
#   scripts/check-version.sh v0.2.0
set -euo pipefail
cd "$(dirname "$0")/.."

tag="${1:?usage: $0 <tag such as v0.2.0>}"
want="${tag#v}"
cargo_version=$(sed -n '/^\[workspace\.package\]/,/^\[/ s/^version = "\(.*\)"/\1/p' Cargo.toml)
lock_version=$(sed -n '/^name = "blink-app"$/{n;s/^version = "\(.*\)"/\1/p;}' Cargo.lock)
npm_version=$(node -p 'require("./package.json").version')

status=0
for pair in "Cargo.toml:$cargo_version" "Cargo.lock:$lock_version" "package.json:$npm_version"; do
  if [ "${pair#*:}" != "$want" ]; then
    echo "::error::${pair%%:*} has version ${pair#*:}, but the tag is $tag (run scripts/set-version.sh $want)"
    status=1
  fi
done
[ "$status" -eq 0 ] && echo "version $want matches $tag"
exit "$status"
