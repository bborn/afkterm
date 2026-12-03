#!/usr/bin/env bash
# Re-renders the app icon PNG from app-icon.svg (the web icon, full-bleed: iOS
# rounds the corners itself). Needs rsvg-convert and ImageMagick. Commit the PNG.
set -euo pipefail
cd "$(dirname "$0")"
out=../Afkterm/Resources/Assets.xcassets/AppIcon.appiconset/AppIcon.png
rsvg-convert -w 1024 -h 1024 app-icon.svg -o "$out"
# App Store Connect rejects an app icon with an alpha channel.
magick "$out" -background black -alpha remove -alpha off -strip "PNG24:$out"
