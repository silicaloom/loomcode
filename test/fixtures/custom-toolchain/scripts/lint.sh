#!/bin/sh
set -eu
if grep -q "ready" app/main.txt; then
  echo "custom lint passed"
  exit 0
fi
echo "custom lint failed" >&2
exit 1
