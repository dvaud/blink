#!/usr/bin/env bash
# Sets the app version everywhere it is written: Cargo.toml (workspace), Cargo.lock,
# package.json and package-lock.json. The version Blink reports and updates to comes from
# Cargo.toml; the release workflow checks that the tag matches all of them.
#
#   scripts/set-version.sh 0.2.0
set -euo pipefail
cd "$(dirname "$0")/.."

version="${1:-}"
if ! [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
  echo "usage: $0 <version>   (semver, such as 0.2.0)" >&2
  exit 2
fi

# The first `version = ` line after [workspace.package].
sed -i.bak -E '/^\[workspace\.package\]/,/^\[/ s/^version = ".*"/version = "'"$version"'"/' Cargo.toml
rm -f Cargo.toml.bak
cargo metadata --format-version 1 --offline > /dev/null # rewrites Cargo.lock
npm version "$version" --no-git-tag-version --allow-same-version > /dev/null

scripts/check-version.sh "v$version"
echo "Now commit, then: git tag v$version && git push origin main v$version"
