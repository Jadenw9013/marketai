#!/usr/bin/env sh
# Growth Intelligence CLI wrapper for POSIX shells (Git Bash, macOS, Linux).
DIR="$(cd "$(dirname "$0")" && pwd)"
exec "$DIR/node_modules/.bin/tsx" "$DIR/src/cli/main.ts" "$@"
