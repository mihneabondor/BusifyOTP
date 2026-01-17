#!/bin/bash
set -e

DATA_DIR="/otp/data"

# OTP 2.5+ keeps everything in one directory and looks for:
# - build-config.json (build configuration)
# - router-config.json (router configuration)
# - *.pbf (OSM data)
# - gtfs.zip or gtfs/ (GTFS data)
# - graph.obj (built graph, created by --build --save)

GRAPH_FILE="$DATA_DIR/graph.obj"

# Check if graph exists
if [ ! -f "$GRAPH_FILE" ]; then
    echo "========================================"
    echo "Graph not found at $GRAPH_FILE"
    echo "Building graph from data in $DATA_DIR..."
    echo "========================================"
    echo ""
    echo "Contents of $DATA_DIR:"
    ls -la $DATA_DIR
    echo ""

    # Build the graph and save it
    # OTP 2.5+ uses --build --save to build and save the graph in the same directory
    java -Xmx4G -jar /otp/otp.jar --build --save $DATA_DIR

    echo ""
    echo "Graph build complete!"
    echo ""
fi

echo "========================================"
echo "Starting OTP server..."
echo "Loading graph from $DATA_DIR"
echo "========================================"

# Start OTP server - OTP 2.5+ uses --load to load graph and --serve to start server
exec java -Xmx4G -jar /otp/otp.jar --load $DATA_DIR --serve
