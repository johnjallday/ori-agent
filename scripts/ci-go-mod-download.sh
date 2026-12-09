#!/usr/bin/env bash
# Download the module graph for a CI job, retrying when the module proxy drops
# a transfer.
#
# Go falls back from one GOPROXY entry to the next only on 404 or 410, so a
# reset from proxy.golang.org mid-download ("stream error: ... INTERNAL_ERROR;
# received from peer") otherwise fails the job before any test runs. A missed
# module cache makes every shard download at once, which is when this shows.
#
# ORI_GO_MOD_DOWNLOAD_ATTEMPTS (default 3) and ORI_GO_MOD_DOWNLOAD_PAUSE
# (seconds, default 15; the pause grows with each attempt) tune the retry.
set -uo pipefail

attempts="${ORI_GO_MOD_DOWNLOAD_ATTEMPTS:-3}"
pause="${ORI_GO_MOD_DOWNLOAD_PAUSE:-15}"

attempt=1
while :; do
	if go mod download "$@"; then
		exit 0
	fi
	if [ "$attempt" -ge "$attempts" ]; then
		echo "::error title=Go module download failed::go mod download failed $attempts times" >&2
		exit 1
	fi
	wait=$((pause * attempt))
	echo "::warning title=Go module download retried::go mod download failed (attempt $attempt of $attempts); trying again in ${wait}s" >&2
	sleep "$wait"
	attempt=$((attempt + 1))
done
