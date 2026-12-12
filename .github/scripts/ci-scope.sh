#!/usr/bin/env bash
# Consume the NUL-separated diff, including both sides of renames.
set -euo pipefail
stacks=true
while IFS= read -r -d '' path; do
  case "$path" in
    docs/*.md|AGENTS.md|CONTRIBUTING.md) stacks=false ;;
    *) stacks=true; break ;;
  esac
done
echo "stacks=$stacks"
