#!/bin/sh
# Starts one kit hook: hook.sh <node the kit was installed with> <hook script> [args…]
# The pinned Node is tried first; if an nvm or Homebrew upgrade removed it,
# `node` on PATH is used instead. A hook must never print an error or fail
# the session, so stderr is discarded and the exit code is always 0. Stdout
# (the context session start adds) passes through.
pinned=$1
shift
if [ -x "$pinned" ]; then
  node=$pinned
else
  node=$(command -v node 2>/dev/null) || exit 0
fi
"$node" --experimental-strip-types --no-warnings "$@" 2>/dev/null
exit 0
