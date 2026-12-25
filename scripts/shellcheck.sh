#!/usr/bin/env bash
# Checks every shell script in the repository with ShellCheck, in its official image. Settings: .shellcheckrc.
set -euo pipefail
image=koalaman/shellcheck:v0.12.0@sha256:58f379f5dc85dd049c9795f66706745f7cf9c8638f5149f4a5b87c0d42de4149
# Scripts by their first line; env.sh is only sourced, so it has none.
mapfile -t files < <(git grep -lE '^#!.*[/ ](ba)?sh( |$)' && echo deploy/obur/env.sh)
docker run --rm -v "$PWD:/mnt:ro" "$image" "${files[@]}"
echo "ShellCheck: ${#files[@]} scripts, nothing found"
