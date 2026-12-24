# Installer smoke test

New RC and stable releases ship one installer, `OriAgent-<version>-arm64.dmg`,
for Apple Silicon Macs. Previously published downloads remain available.

## Local snapshot

On an Apple Silicon Mac with the Go and macOS build tools and GoReleaser v2,
run `make smoke-test`. It builds the DMG in `dist/` and tests the app copied
from it. It does not create a tag, publish a release or install to Applications.

## Release gate

Before publication, `release.yml` calls `smoke-tests.yml`. Only the job that
fetches the draft assets has write access. A separate read-only macOS job:

1. Checks the DMG against the published SHA-256 checksum and mounts it.
2. Copies the app and checks that its launcher, server, calendar and contacts
   helpers and folder picker are arm64. With signing enabled, it verifies the identity.
3. Runs the installed server with a disposable home and data directory. Both
   `/health` and the exact version from `/api/updates/version` must match.

A failed or skipped check blocks publication. To recheck an existing release
made with this workflow, run `gh workflow run smoke-tests.yml -f release_tag=TAG`
with its exact tag. A green check is not evidence of native UI, Gatekeeper,
permissions, integrations or upgrades working. Follow the
[RC test protocol](../RC_TEST_PROTOCOL.md) and [release checklist](../RELEASE_CHECKLIST.md).
