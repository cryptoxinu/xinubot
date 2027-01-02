#!/usr/bin/env bash
# Draws the pictures of the app icon from docs/design/app-icon into the two asset catalogs. Run it on Linux after a
# change of a drawing, and commit what it wrote. It needs rsvg-convert and ImageMagick:
#   sudo apt-get install librsvg2-bin imagemagick
set -euo pipefail
cd "$(dirname "$0")/.."
drawings=docs/design/app-icon

# draw <drawing> <pixels> <picture> [how ImageMagick treats the transparent parts]...
draw() {
  local from=$1 pixels=$2 to=$3
  shift 3
  rsvg-convert -w "$pixels" -h "$pixels" "$drawings/$from.svg" | convert png:- "$@" -strip \
    -define png:exclude-chunk=date,time,tEXt,zTXt "png:$to"
}

phone=apps/ios/App/Assets.xcassets/AppIcon.appiconset
# Apple refuses an icon with an alpha channel. The dark one has it on purpose: the system draws the ground.
draw light 1024 "$phone/light.png" -alpha off -define png:color-type=2
draw dark 1024 "$phone/dark.png" -define png:color-type=6
draw tinted 1024 "$phone/tinted.png" -alpha off -define png:color-type=2

mac=apps/shared/Icon/Mac.xcassets/AppIcon.appiconset
for ((pixels = 16; pixels <= 1024; pixels *= 2)); do
  draw mac "$pixels" "$mac/$pixels.png" -define png:color-type=6
done
