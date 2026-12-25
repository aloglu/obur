#!/usr/bin/env sh
# Runs Playwright in the official image matching the installed @playwright/test version. Host networking lets
# the tests reach the development PostgreSQL on localhost (npm run db:start). OBUR_E2E_DOCKER: the container has no
# sound device, so Firefox skips Speak there.
set -eu
version=$(node -p "require('@playwright/test/package.json').version")
exec docker run --rm --ipc=host --network host -u "$(id -u):$(id -g)" -e HOME=/tmp -e CI=1 -e OBUR_E2E_DOCKER=1 \
	-e OBUR_SPEED -e OBUR_README_PICTURE \
	-v "$PWD":/work -w /work "mcr.microsoft.com/playwright:v${version}-noble" npx playwright test "$@"
