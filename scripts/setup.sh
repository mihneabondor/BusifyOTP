#!/bin/bash
#
# BusifyOTP Setup Script
# Complete setup for OpenTripPlanner with real-time GTFS data
#

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

echo "================================================"
echo "     BusifyOTP Setup Script"
echo "================================================"
echo ""

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Check prerequisites
echo "Checking prerequisites..."

check_command() {
    if ! command -v $1 &> /dev/null; then
        echo -e "${RED}Error: $1 is required but not installed.${NC}"
        exit 1
    fi
    echo -e "  ${GREEN}✓${NC} $1"
}

check_command docker
check_command node
check_command npm
check_command curl

echo ""

# Step 1: Create directories
echo "Step 1: Creating directories..."
mkdir -p "$PROJECT_DIR/data"
mkdir -p "$PROJECT_DIR/graphs"
mkdir -p "$PROJECT_DIR/logs"
echo -e "  ${GREEN}✓${NC} Directories created"
echo ""

# Step 2: Install script dependencies
echo "Step 2: Installing script dependencies..."
cd "$PROJECT_DIR/scripts"
npm install
echo -e "  ${GREEN}✓${NC} Script dependencies installed"
echo ""

# Step 3: Download OSM data
echo "Step 3: Downloading OpenStreetMap data for Cluj-Napoca..."
echo "  This may take a few minutes..."

BBOX="23.45,46.65,23.75,46.85"
OSM_FILE="$PROJECT_DIR/data/romania-cluj.osm.pbf"

if [ -f "$OSM_FILE" ]; then
    echo -e "  ${YELLOW}!${NC} OSM file already exists, skipping download"
else
    # Download from Overpass API
    curl -L "https://overpass-api.de/api/map?bbox=$BBOX" -o "$PROJECT_DIR/data/romania-cluj.osm"

    # Try to convert to PBF if osmium is available
    if command -v osmium &> /dev/null; then
        osmium cat "$PROJECT_DIR/data/romania-cluj.osm" -o "$OSM_FILE"
        rm "$PROJECT_DIR/data/romania-cluj.osm"
        echo -e "  ${GREEN}✓${NC} OSM data downloaded and converted to PBF"
    else
        mv "$PROJECT_DIR/data/romania-cluj.osm" "$OSM_FILE"
        echo -e "  ${YELLOW}!${NC} OSM data downloaded (osmium not installed, using .osm format)"
    fi
fi
echo ""

# Step 4: Generate GTFS data
echo "Step 4: Generating GTFS data from Tranzy API..."
cd "$PROJECT_DIR/scripts"
node convert-gtfs.js --source tranzy --output "$PROJECT_DIR/data"
echo -e "  ${GREEN}✓${NC} GTFS data generated"
echo ""

# Step 5: Copy config files to data directory
echo "Step 5: Copying configuration files..."
cp "$PROJECT_DIR/build-config.json" "$PROJECT_DIR/data/"
cp "$PROJECT_DIR/router-config.json" "$PROJECT_DIR/data/"
echo -e "  ${GREEN}✓${NC} Configuration files copied"
echo ""

# Step 6: Build Docker images
echo "Step 6: Building Docker images..."
cd "$PROJECT_DIR"
docker compose build
echo -e "  ${GREEN}✓${NC} Docker images built"
echo ""

# Step 7: Build OTP graph
echo "Step 7: Building OpenTripPlanner graph..."
echo "  This may take 5-10 minutes depending on your hardware..."
docker compose run --rm otp --build /otp/data --save /otp/graphs
echo -e "  ${GREEN}✓${NC} OTP graph built"
echo ""

# Step 8: Start services
echo "Step 8: Starting services..."
docker compose up -d
echo -e "  ${GREEN}✓${NC} Services started"
echo ""

# Wait for services to be ready
echo "Waiting for services to be ready..."
sleep 10

# Health checks
echo "Checking service health..."

OTP_HEALTH=$(curl -s http://localhost:8080/otp/actuators/health 2>/dev/null || echo "failed")
if [[ "$OTP_HEALTH" == *"UP"* ]] || [[ "$OTP_HEALTH" == *"status"* ]]; then
    echo -e "  ${GREEN}✓${NC} OpenTripPlanner is running on http://localhost:8080"
else
    echo -e "  ${YELLOW}!${NC} OpenTripPlanner is starting... (may take a minute)"
fi

GTFS_RT_HEALTH=$(curl -s http://localhost:8081/health 2>/dev/null || echo "failed")
if [[ "$GTFS_RT_HEALTH" == *"ok"* ]]; then
    echo -e "  ${GREEN}✓${NC} GTFS-RT Server is running on http://localhost:8081"
else
    echo -e "  ${YELLOW}!${NC} GTFS-RT Server is starting..."
fi

echo ""
echo "================================================"
echo -e "  ${GREEN}Setup Complete!${NC}"
echo "================================================"
echo ""
echo "Services:"
echo "  - OpenTripPlanner: http://localhost:8080"
echo "  - GTFS-RT Server:  http://localhost:8081"
echo ""
echo "Test routing:"
echo "  curl 'http://localhost:8080/otp/routers/default/plan?fromPlace=46.7712,23.5897&toPlace=46.7833,23.6256&mode=TRANSIT,WALK'"
echo ""
echo "View logs:"
echo "  docker compose logs -f"
echo ""
echo "Stop services:"
echo "  docker compose down"
echo ""
echo "Next steps:"
echo "  1. Copy integration files to BusifyServer"
echo "  2. See integration/INTEGRATION_GUIDE.md for details"
echo ""
