#!/usr/bin/env bash
#
# home-sheet-fixtures.sh — write the Home sheet demo library into DIR.
#
# Usage: ./scripts/home-sheet-fixtures.sh DIR [SONGS_PER_ALBUM]
#
# DIR must be an existing directory under $TMPDIR (a demo or e2e sandbox), so a
# fixture never lands in real folders. It writes DIR/Song Library:
#
#   Albums/<five albums>/<songs>/…  song folders, one project file each
#                                   (SONGS_PER_ALBUM, default 5)
#   Albums/Salt/Broken/Broken.rpp   a damaged project file
#   Templates/*.rpp                 loose templates: one candidate folder
#   Templates/Band Session/…        and one template in its own folder
#   Backups/<dated folders>/…       copies of earlier songs
#
# Project files are small valid REAPER projects (tempo, two tracks, a marker,
# one item). Nothing here drives an application.
set -euo pipefail
umask 027

dir="${1:-}"
songs="${2:-5}"
if [[ -z "$dir" || ! -d "$dir" || ! "$songs" =~ ^[1-9][0-9]*$ ]]; then
	echo "usage: $0 DIR [SONGS_PER_ALBUM] (DIR is an existing directory under \$TMPDIR)" >&2
	exit 2
fi
dir="$(cd "$dir" && pwd -P)"
tmp="$(cd "${TMPDIR:-/tmp}" && pwd -P)"
case "$dir" in
"$tmp"/*) ;;
*)
	echo "refusing: $dir is not under \$TMPDIR ($tmp)" >&2
	exit 2
	;;
esac

library="$dir/Song Library"
if [[ -e "$library" ]]; then
	echo "refusing: $library already exists" >&2
	exit 2
fi

# project FILE TEMPO SECONDS TRACK...
project() {
	local file="$1" tempo="$2" seconds="$3"
	shift 3
	mkdir -p "$(dirname "$file")"
	{
		printf '<REAPER_PROJECT 0.1 "7.28/macOS-arm64" 1764500000\n'
		printf '  TEMPO %s 4 4\n' "$tempo"
		printf '  MARKER 1 8 "Verse" 0 0 1 R {00000000-0000-0000-0000-000000000001} 0\n'
		for track in "$@"; do
			printf '  <TRACK\n    NAME "%s"\n    <ITEM\n      POSITION 0\n      LENGTH %s\n    >\n  >\n' "$track" "$seconds"
		done
		printf '>\n'
	} >"$file"
}

albums=("Blue Hour" "Night Bus" "Paper Moon" "Red Line" "Salt")
words=(Lantern Harbor Static Juniper Ribbon Canyon Velvet Orchard Signal Willow)
number=0
for album in "${albums[@]}"; do
	for ((i = 0; i < songs; i++)); do
		title="${words[$((number % ${#words[@]}))]} $((number + 1))"
		project "$library/Albums/$album/$title/$title.rpp" "$((84 + number % 60))" "$((150 + number % 90))" Kick Vocal
		number=$((number + 1))
	done
done
mkdir -p "$library/Albums/Salt/Broken"
printf 'this is not a project file\n' >"$library/Albums/Salt/Broken/Broken.rpp"

project "$library/Templates/Drum Template.rpp" 120 1 Drums
project "$library/Templates/Vocal Template.rpp" 120 1 Vocal
project "$library/Templates/Band Session/Band Session.rpp" 120 1 Guitar Bass Drums

for date in 2025-03-01 2025-06-14 2025-11-02; do
	project "$library/Backups/$date/Lantern 1/Lantern 1.rpp" 84 150 Kick
	project "$library/Backups/$date/Harbor 2/Harbor 2.rpp" 85 151 Kick
	touch -t "${date//-/}1200" "$library/Backups/$date/Lantern 1/Lantern 1.rpp" "$library/Backups/$date/Harbor 2/Harbor 2.rpp"
done

find "$library" -name '*.rpp' -exec chmod 600 {} +
echo "$library"
