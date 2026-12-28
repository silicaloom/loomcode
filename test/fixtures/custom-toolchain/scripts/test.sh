#!/bin/sh
set -eu
if grep -qx "ready" app/main.txt; then
  echo "custom test passed"
  exit 0
fi
echo "custom test failed" >&2
exit 1
