#!/bin/bash

# Build plugin archives and an index that can be published by GitHub Pages.
# Usage: ./build_site.sh [source-directory] [output-directory]

set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source_dir="${1:-.}"
outdir="${2:-_site}"

if [[ "$outdir" == "/" || "$outdir" == "." ]]; then
    echo "Refusing to use '$outdir' as the output directory." >&2
    exit 1
fi

rm -rf -- "$outdir"
mkdir -p -- "$outdir"

# Use this checkout's build files for every source branch so an older
# generator on main or dev cannot override the release process.
make -C "$source_dir" -f "$script_dir/Makefile" GENERATE_INDEX_SCRIPT="$script_dir/generate_index_from_zips.sh"

cp "$source_dir"/bin/*.zip "$outdir"/
cp "$source_dir/index.yml" "$outdir/index.yml"

# The published index and archives live in the same directory.
sed -i 's#^  path: bin/#  path: #' "$outdir/index.yml"

echo "Built $outdir/index.yml and plugin archives."
