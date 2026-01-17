#!/bin/bash
# Download OpenStreetMap data for Cluj-Napoca area

set -e

DATA_DIR="$(dirname "$0")/../data"
mkdir -p "$DATA_DIR"

# Cluj-Napoca bounding box (with some buffer for surrounding areas)
# minLon, minLat, maxLon, maxLat
BBOX="23.45,46.65,23.75,46.85"

echo "Downloading OSM data for Cluj-Napoca area..."
echo "Bounding box: $BBOX"

# Option 1: Use Overpass API (smaller, faster for city-sized areas)
OVERPASS_URL="https://overpass-api.de/api/map?bbox=$BBOX"

curl -L "$OVERPASS_URL" -o "$DATA_DIR/romania-cluj.osm"

# Convert to PBF format (requires osmium-tool)
if command -v osmium &> /dev/null; then
    echo "Converting to PBF format..."
    osmium cat "$DATA_DIR/romania-cluj.osm" -o "$DATA_DIR/romania-cluj.osm.pbf"
    rm "$DATA_DIR/romania-cluj.osm"
    echo "OSM data saved to $DATA_DIR/romania-cluj.osm.pbf"
else
    echo "Warning: osmium-tool not installed. Keeping .osm format."
    echo "Install with: brew install osmium-tool (macOS) or apt install osmium-tool (Ubuntu)"
    mv "$DATA_DIR/romania-cluj.osm" "$DATA_DIR/romania-cluj.osm.pbf"
fi

echo "Done!"
