# BusifyOTP

OpenTripPlanner integration for Busify - Cluj-Napoca public transit routing with real-time vehicle tracking.

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                      BusifyOTP Stack                        │
├─────────────────────────────────────────────────────────────┤
│  ┌─────────────────┐     ┌─────────────────────────────┐   │
│  │  OpenTripPlanner │◄────│      GTFS-RT Server         │   │
│  │    (Port 8080)   │     │       (Port 8081)           │   │
│  │                  │     │                             │   │
│  │  - Routing API   │     │  - Vehicle Positions        │   │
│  │  - Graph Build   │     │  - Trip Updates             │   │
│  │  - Real-time     │     │  - Fetches from Tranzy API  │   │
│  └────────┬─────────┘     └──────────────┬──────────────┘   │
│           │                              │                   │
│           ▼                              ▼                   │
│  ┌─────────────────────────────────────────────────────┐    │
│  │                    Data Layer                        │    │
│  │  - GTFS Static (gtfs.zip)                           │    │
│  │  - OSM Data (romania-cluj.osm.pbf)                  │    │
│  │  - Built Graph (graphs/)                            │    │
│  └─────────────────────────────────────────────────────┘    │
└─────────────────────────────────────────────────────────────┘
```

## Quick Start

### 1. Prepare Data

```bash
# Create and copy environment file
cp .env.example .env

# Download OSM data for Cluj-Napoca
chmod +x scripts/download-osm.sh
./scripts/download-osm.sh

# Generate GTFS from Tranzy API (run from BusifyServer or use the conversion script)
node scripts/convert-gtfs.js
```

### 2. Build the Graph

```bash
# First time only - build the routing graph
docker compose run --rm otp --build /otp/data --save /otp/graphs
```

### 3. Start Services

```bash
# Start OTP + GTFS-RT server
docker compose up -d

# View logs
docker compose logs -f
```

### 4. Test the API

```bash
# Health check
curl http://localhost:8080/otp/actuators/health

# Plan a route (example: Piata Unirii to Iulius Mall)
curl "http://localhost:8080/otp/routers/default/plan?fromPlace=46.7712,23.5897&toPlace=46.7833,23.6256&mode=TRANSIT,WALK"
```

## API Endpoints

### Routing

| Endpoint | Description |
|----------|-------------|
| `GET /otp/routers/default/plan` | Plan a trip |
| `GET /otp/routers/default/index/stops` | List all stops |
| `GET /otp/routers/default/index/routes` | List all routes |

### Query Parameters for /plan

| Parameter | Description | Example |
|-----------|-------------|---------|
| `fromPlace` | Origin (lat,lon) | `46.7712,23.5897` |
| `toPlace` | Destination (lat,lon) | `46.7833,23.6256` |
| `mode` | Transport modes | `TRANSIT,WALK` |
| `date` | Travel date | `2026-01-17` |
| `time` | Travel time | `10:00:00` |
| `arriveBy` | Arrive by time? | `false` |
| `numItineraries` | Number of results | `5` |

## Directory Structure

```
BusifyOTP/
├── Dockerfile              # OTP container image
├── docker-compose.yml      # Service orchestration
├── build-config.json       # OTP graph build config
├── router-config.json      # OTP runtime config (incl. GTFS-RT)
├── data/                   # Input data (GTFS + OSM)
│   ├── gtfs.zip           # GTFS static feed
│   └── romania-cluj.osm.pbf
├── graphs/                 # Built graph (auto-generated)
├── gtfs-rt-server/        # Real-time data server
│   ├── Dockerfile
│   ├── package.json
│   └── server.js
└── scripts/
    ├── download-osm.sh    # Download OSM data
    └── convert-gtfs.js    # Convert JSON to GTFS
```

## Updating Data

### Update GTFS (Weekly)

```bash
# Re-run GTFS conversion
node scripts/convert-gtfs.js

# Rebuild graph
docker compose down
docker compose run --rm otp --build /otp/data --save /otp/graphs
docker compose up -d
```

### Real-time Updates

The GTFS-RT server automatically fetches vehicle positions every 10 seconds from Tranzy API and provides them to OTP.

## Troubleshooting

### Graph build fails
- Ensure you have at least 4GB RAM available
- Check that `data/gtfs.zip` and `data/romania-cluj.osm.pbf` exist
- Review build logs: `docker compose logs otp`

### No real-time updates
- Check GTFS-RT server: `curl http://localhost:8081/health`
- Verify Tranzy API key in `.env`

### OTP won't start
- Ensure graph was built first
- Check if port 8080 is available
