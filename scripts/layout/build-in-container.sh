#!/usr/bin/env bash
# Build Anduril targets at one commit and extract their EEPROM layouts (add-eeprom-editor D1, D2).
#
#   build-in-container.sh <commit> [name ...]
#
# If <commit> is not in the upstream repository (a release built from an unpublished commit,
# hex names like r2026-09-12-1-g66a469d), FALLBACK_TAG is checked out instead and the version
# string is set to FALLBACK_VERSION. The byte-for-byte comparison at ingest still decides.
#
# REPO (env) is the repository to build, default upstream. A fork also needs REPO_ID (env, used
# for its clone /cache/src-<REPO_ID>); its clone never holds tags, so the version string has the
# commit form MODEL.0.<hash> as on a fork build from a checkout without release tags
# (add-fork-layouts D3). With INFO_ONLY=1 only /out/MODELS, /out/LICENSE and /out/commit (the
# full hash) of <commit> are written; nothing is built.
#
# Mounts: /cache (persistent: anduril clone, DFPs per dfp-install.sh hash), /out (results).
# For every target `hw/<vendor>/<model>/**/anduril.h` (or only the given names) writes
#   /out/<name>.hex, /out/<name>.elf, /out/<name>.layout.json (extract.py output) on success
# and one line per target to /out/builds.tsv: <name> TAB ok|fail TAB <message>.
# The version string is generated like upstream's build-all.sh (git describe), so a build of
# the release commit reproduces the published hex byte for byte.
set -euo pipefail
COMMIT="$1"; shift
WANT=("$@")
UPSTREAM=https://github.com/ToyKeeper/anduril.git
REPO=${REPO:-$UPSTREAM}
if [ "$REPO" = "$UPSTREAM" ]; then
  SRC=/cache/anduril
else
  if ! [[ "${REPO_ID:-}" =~ ^[a-z0-9][a-z0-9-]*$ ]]; then echo "REPO_ID missing or unsafe for $REPO" >&2; exit 4; fi
  SRC="/cache/src-$REPO_ID"
fi

git config --global --add safe.directory '*'
if [ "$REPO" = "$UPSTREAM" ]; then
  [ -d "$SRC/.git" ] || git clone --quiet "$REPO" "$SRC"
  cd "$SRC"
  git fetch --quiet --tags origin
else
  [ -d "$SRC/.git" ] || git clone --quiet --no-tags "$REPO" "$SRC"
  cd "$SRC"
  git fetch --quiet --no-tags origin
  # no tag of any kind: git describe must fall back to the commit form (D3)
  git tag -l | xargs -r git tag -d > /dev/null
fi
VERSION_OVERRIDE=""
if git cat-file -e "$COMMIT^{commit}" 2>/dev/null; then
  git checkout --quiet --force "$COMMIT"
elif [ "$REPO" = "$UPSTREAM" ] && [ -n "${FALLBACK_TAG:-}" ] && [ -n "${FALLBACK_VERSION:-}" ]; then
  echo "commit $COMMIT not found upstream; building $FALLBACK_TAG as version $FALLBACK_VERSION"
  git checkout --quiet --force "$FALLBACK_TAG"
  VERSION_OVERRIDE="$FALLBACK_VERSION"
else
  echo "commit $COMMIT not found in $REPO" >&2
  exit 3
fi
git clean -qfdx -e arch/dfp

if [ "${INFO_ONLY:-}" = 1 ]; then
  mkdir -p /out
  cp MODELS /out/MODELS
  [ -f LICENSE ] && cp LICENSE /out/LICENSE
  git rev-parse HEAD > /out/commit
  exit 0
fi

# DFPs: cached per version of the install script (versions are pinned in it).
DFPKEY=$(sha256sum bin/dfp-install.sh | cut -c1-16)
DFPCACHE="/cache/dfp-$DFPKEY"
if [ ! -d "$DFPCACHE" ]; then
  rm -rf arch/dfp
  ./make dfp > /tmp/dfp.log 2>&1 || { tail -20 /tmp/dfp.log; echo "DFP install failed" >&2; exit 2; }
  rm -rf arch/dfp/zip
  mv arch/dfp "$DFPCACHE"
fi
export ANDURIL_DFP_PATH="$DFPCACHE"

# version.h exactly as bin/build-all.sh's make-version-h
UI=anduril
REV=${VERSION_OVERRIDE:-$(bin/version-string.sh c)}
mkdir -p ".build/$UI"
echo '#define VERSION_NUMBER "'"$REV"'"' > ".build/$UI/version.h"
echo "version: $REV"

mkdir -p /out
: > /out/builds.tsv
shopt -s globstar
for TARGET in hw/*/*/**/"$UI".h; do
  NAME=$(echo "$TARGET" | sed -E "s|^hw/||; s|/$UI\.h$||; s|/|-|g")
  if [ ${#WANT[@]} -gt 0 ]; then
    hit=0; for w in "${WANT[@]}"; do [ "$w" = "$NAME" ] && hit=1; done
    [ $hit = 1 ] || continue
  fi
  if LOG=$(bin/build.sh "$TARGET" 2>&1); then
    cp "ui/$UI/$UI.hex" "/out/$NAME.hex"
    cp "ui/$UI/$UI.elf" "/out/$NAME.elf"
    if ! python3 -I /layout/extract.py "/out/$NAME.elf" "/out/$NAME.hex" "$SRC" > "/out/$NAME.layout.json" 2> /tmp/extract.err; then
      python3 -I -c 'import json,sys; print(json.dumps({"noLayout": "extract failed: " + sys.argv[1][-300:]}))' "$(cat /tmp/extract.err)" > "/out/$NAME.layout.json"
    fi
    printf '%s\tok\t\n' "$NAME" >> /out/builds.tsv
  else
    printf '%s\tfail\t%s\n' "$NAME" "$(echo "$LOG" | grep -m3 -iE 'error' | tr '\n\t' '  ' | cut -c1-300)" >> /out/builds.tsv
  fi
done
echo "built: $(grep -c $'\tok\t' /out/builds.tsv || true), failed: $(grep -c $'\tfail\t' /out/builds.tsv || true)"
