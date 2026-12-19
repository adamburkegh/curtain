#!/usr/bin/env bash
# Publishes Curtain to adamburkeware.net under /games/curtain/v<version>/
# and /games/curtain/latest/. The version is read from colophon.lob, so
# the folder and the About page say the same thing. The page is
# self-contained (build-page.ts inlines the plates), so it is the only
# file sent.
set -euo pipefail

REMOTE="adamburkeware:adamburkeware.net/games/curtain"   # rclone remote
DISTID="E2FDXBGLUGYH8V"
PAGE="dist/index.html"

DRY=()
case "${1:-}" in
  -n|--dry-run)
    DRY=(--dry-run)
    echo "DRY RUN — no changes will be made"
    ;;
  "") ;;
  *)
    echo "usage: $0 [-n|--dry-run]" >&2
    exit 2
    ;;
esac

VERSION=$(sed -n "s/^ *const VERSION = '\([0-9]*\.[0-9]*\)';$/\1/p" \
  colophon.lob)
if [ -z "$VERSION" ]; then
  echo "deploy: no VERSION found in colophon.lob" >&2
  exit 1
fi
echo "Curtain v$VERSION"

# notlob only warns when the ~on-build hook fails, so the old page is
# removed first: if the hook does not write a new one, the copy fails.
rm -f "$PAGE"
notlob build --output dist
if [ ! -f "$PAGE" ]; then
  echo "deploy: the build wrote no $PAGE; see the hook's output" >&2
  exit 1
fi

# A version's folder is cached for a day; latest for ten minutes.
rclone copyto "$PAGE" "$REMOTE/v$VERSION/index.html" \
  --checksum "${DRY[@]}" \
  --header-upload "Cache-Control: public, max-age=86400" \
  --progress

rclone copyto "$PAGE" "$REMOTE/latest/index.html" \
  --checksum "${DRY[@]}" \
  --header-upload "Cache-Control: public, max-age=600" \
  --progress

if [ ${#DRY[@]} -eq 0 ]; then
  echo "Invalidating CloudFront cache..."
  aws cloudfront create-invalidation \
    --distribution-id "$DISTID" \
    --paths "/games/curtain/v$VERSION/*" "/games/curtain/latest/*" \
    --profile adamburkeware-rw \
    --query "Invalidation.{Id:Id,Status:Status}" --output text
else
  echo "DRY RUN — skipping CloudFront invalidation"
fi
