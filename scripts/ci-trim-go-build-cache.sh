#!/usr/bin/env bash
# Before a unit shard saves its build cache, drop the entries this run did not
# use, so the saved archive holds one run's compilation instead of every
# compilation restored since Go last trimmed (Go keeps unused entries for five
# days, and each run restores the previous archive and adds to it).
#
# Usage: ci-trim-go-build-cache.sh GOCACHE STARTED
#   GOCACHE  the build cache directory (go env GOCACHE)
#   STARTED  the job's start, in seconds since the epoch, taken before the
#            cache was restored
#
# This follows Go's own trim (cmd/go/internal/cache: Trim and markUsed). Only
# cache entries are removed: names ending in -a or -d, one level inside the
# cache's subdirectories; an executable entry is a directory and goes whole.
# Go refreshes an entry's modification time when it uses it, but only when
# that time is more than an hour old. So an entry this run used is at most an
# hour older than STARTED; anything older than that, plus ten minutes for
# find's whole-minute rounding, was not used and is removed.
set -euo pipefail

cache="${1:?usage: ci-trim-go-build-cache.sh GOCACHE STARTED}"
started="${2:?usage: ci-trim-go-build-cache.sh GOCACHE STARTED}"

case "$started" in
'' | *[!0-9]*)
	echo "ci-trim-go-build-cache: STARTED must be seconds since the epoch, got '$started'" >&2
	exit 2
	;;
esac
if [ ! -d "$cache" ]; then
	echo "ci-trim-go-build-cache: no build cache at $cache; nothing to trim"
	exit 0
fi

now=$(date +%s)
if [ "$started" -gt "$now" ]; then
	echo "ci-trim-go-build-cache: STARTED is in the future; nothing trimmed" >&2
	exit 2
fi
minutes=$(((now - started) / 60 + 70))

before=$(du -sk "$cache" | cut -f1)
find "$cache" -mindepth 2 -maxdepth 2 \( -name '*-a' -o -name '*-d' \) -mmin "+$minutes" -exec rm -rf {} +
after=$(du -sk "$cache" | cut -f1)

echo "Go build cache: $((before / 1024)) MiB before, $((after / 1024)) MiB after (removed entries unused for more than $minutes minutes)"
