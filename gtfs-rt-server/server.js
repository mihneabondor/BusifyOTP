/**
 * GTFS-RT Server for Busify
 *
 * Fetches real-time vehicle positions from Tranzy API and serves them
 * in GTFS-Realtime format for OpenTripPlanner consumption.
 *
 * KEY DESIGN NOTE:
 * Tranzy API only provides trip IDs like "43_0" (route_id + direction), without
 * actual arrival/departure times. OTP still works because:
 *
 * 1. STATIC GTFS (convert-gtfs.js):
 *    - Creates "time-expanded" trips: "43_0" -> "43_0_0", "43_0_1", ..., "43_0_18"
 *    - Each variant represents an hourly departure (5AM, 6AM, ..., 11PM)
 *    - Generates synthetic times assuming 2-minute intervals between stops
 *
 * 2. GTFS-RT (this file):
 *    - Maps real-time vehicles to the correct expanded trip based on current hour
 *    - Estimates arrival times using vehicle position + speed + haversine distance
 *    - OTP uses these real-time estimates to override the synthetic static schedule
 *
 * This approach works well for real-time routing even without actual timetables,
 * since OTP will show the actual ETA based on where vehicles currently are.
 *
 * Endpoints:
 * - GET /gtfs-rt/vehicle-positions - Vehicle positions feed (protobuf)
 * - GET /gtfs-rt/vehicle-positions.json - Vehicle positions (JSON for debugging)
 * - GET /gtfs-rt/trip-updates - Trip updates feed (protobuf)
 * - GET /gtfs-rt/trip-updates.json - Trip updates (JSON for debugging)
 * - GET /health - Health check
 */

const express = require('express');
const axios = require('axios');
const GtfsRealtimeBindings = require('gtfs-realtime-bindings');

const app = express();

// Configuration
const CONFIG = {
  port: process.env.PORT || 8081,
  tranzyApiKey: process.env.TRANZY_API_KEY || 'ksRfq3mejazGhBobQYkPrgAUfnFaClVcgTa0eIlJ',
  tranzyAgencyId: process.env.TRANZY_AGENCY_ID || '2',
  updateIntervalSeconds: parseInt(process.env.UPDATE_INTERVAL_SECONDS) || 10,
  feedId: 'ctpcj',
  timezone: 'Europe/Bucharest',
  // Hours array used for time-expanded trips (must match convert-gtfs.js)
  startHours: [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]
};

// API key rotation (same as BusifyServer)
const vehiclesKeys = [
  'TxUpzDZrY1Snplzx5ty1nTXAr4donKGQQkYQDtBC',
  'WRvXb9wVLL0ZW0UuBx0oqDKBCUZuq5dH7KbmeQH1',
  'AUfo8jxDNIMggv0sMXZOchk8LYszx9lFJmbFTuKq',
  '6LKjHLSnJNTbaQkJTTcDCzXdee1NthOALe1izn1c',
  '4IOaOTFK3SLuO6wl0gdgL8YdZpFPKGbsIxN5HDuA',
  't3kbfyl5SZxtgN8w453W0hvPdUdInoMl05OwKeqo',
  'HAUyncXFDL1f3jchVEQHF1bRmeH8hicQ0IwJPRk5',
  'Hba0myojmkpHGvQmqhFCY7Eo4G3s5YFSY48mpNZr',
  'Ti4fzRZP7kDk7Eqz8Cu4d9IUHD4B5e6A9QHe8XLA'
];
let keyIndex = 0;

// Cache for vehicle data
let vehicleCache = {
  data: [],
  timestamp: 0
};

// Cache for static data (trips, routes)
let staticCache = {
  trips: [],
  routes: [],
  stops: [],
  stopTimes: [],
  loaded: false
};

/**
 * Fetch vehicles from Tranzy API
 */
async function fetchVehicles() {
  const apiKey = vehiclesKeys[keyIndex];
  keyIndex = (keyIndex + 1) % vehiclesKeys.length;

  try {
    const response = await axios.get('https://api.tranzy.ai/v1/opendata/vehicles', {
      headers: {
        'X-Agency-Id': CONFIG.tranzyAgencyId,
        'Accept': 'application/json',
        'X-API-KEY': apiKey
      }
    });

    const now = new Date();

    // Filter out stale vehicles (not updated in last 5 minutes)
    const vehicles = response.data.filter(v => {
      if (!v.timestamp) return false;
      const updatedAt = new Date(v.timestamp);
      const diffMinutes = (now - updatedAt) / (1000 * 60);
      return diffMinutes <= 5;
    });

    vehicleCache = {
      data: vehicles,
      timestamp: Date.now()
    };

    console.log(`Fetched ${vehicles.length} active vehicles`);
    return vehicles;
  } catch (error) {
    console.error('Error fetching vehicles:', error.message);
    return vehicleCache.data;
  }
}

/**
 * Fetch static GTFS data for enrichment
 */
async function fetchStaticData() {
  const headers = {
    'X-Agency-Id': CONFIG.tranzyAgencyId,
    'Accept': 'application/json',
    'X-API-KEY': CONFIG.tranzyApiKey
  };

  try {
    const [trips, routes, stops, stopTimes] = await Promise.all([
      axios.get('https://api.tranzy.ai/v1/opendata/trips', { headers }),
      axios.get('https://api.tranzy.ai/v1/opendata/routes', { headers }),
      axios.get('https://api.tranzy.ai/v1/opendata/stops', { headers }),
      axios.get('https://api.tranzy.ai/v1/opendata/stop_times', { headers })
    ]);

    staticCache = {
      trips: trips.data,
      routes: routes.data,
      stops: stops.data,
      stopTimes: stopTimes.data,
      loaded: true
    };

    console.log('Static data loaded');
  } catch (error) {
    console.error('Error fetching static data:', error.message);
  }
}

/**
 * Build GTFS-RT VehiclePositions feed
 */
function buildVehiclePositionsFeed(vehicles) {
  const FeedMessage = GtfsRealtimeBindings.transit_realtime.FeedMessage;
  const FeedHeader = GtfsRealtimeBindings.transit_realtime.FeedHeader;
  const FeedEntity = GtfsRealtimeBindings.transit_realtime.FeedEntity;
  const VehiclePosition = GtfsRealtimeBindings.transit_realtime.VehiclePosition;
  const Position = GtfsRealtimeBindings.transit_realtime.Position;
  const TripDescriptor = GtfsRealtimeBindings.transit_realtime.TripDescriptor;
  const VehicleDescriptor = GtfsRealtimeBindings.transit_realtime.VehicleDescriptor;

  const entities = vehicles.map((v, idx) => {
    // Find trip info
    const trip = staticCache.trips.find(t => t.trip_id === v.trip_id);

    const entity = {
      id: `vehicle_${v.id || idx}`,
      vehicle: {
        trip: {
          tripId: mapToExpandedTripId(v.trip_id), // Map to time-expanded GTFS trip ID
          routeId: v.route_id ? String(v.route_id) : undefined,
          directionId: trip ? trip.direction_id : undefined
        },
        vehicle: {
          id: String(v.id || v.label),
          label: v.label || String(v.id)
        },
        position: {
          latitude: v.latitude,
          longitude: v.longitude,
          bearing: v.bearing || 0,
          speed: v.speed ? v.speed * 0.277778 : undefined // km/h to m/s
        },
        timestamp: v.timestamp ? Math.floor(new Date(v.timestamp).getTime() / 1000) : Math.floor(Date.now() / 1000),
        congestionLevel: 0, // UNKNOWN_CONGESTION_LEVEL
        occupancyStatus: 0  // EMPTY (we don't have this data)
      }
    };

    return entity;
  });

  const feed = {
    header: {
      gtfsRealtimeVersion: '2.0',
      incrementality: 0, // FULL_DATASET
      timestamp: Math.floor(Date.now() / 1000)
    },
    entity: entities
  };

  return feed;
}

/**
 * Build GTFS-RT TripUpdates feed
 * Provides estimated arrival times based on vehicle positions
 *
 * Note: Since we only have trip IDs like "43_0" (route_id + direction) without
 * actual arrival/departure times, we estimate arrival times based on:
 * - Vehicle's current position
 * - Vehicle's speed (or default 20 km/h)
 * - Haversine distance to remaining stops
 */
function buildTripUpdatesFeed(vehicles) {
  // Group stop times by BASE trip ID (without the hour index suffix)
  // Tranzy provides trip_id like "43_0", and GTFS has expanded versions like "43_0_0", "43_0_1", etc.
  // We use the base trip_id to look up the stop sequence since all hourly variants share the same stops
  const tripStopTimes = {};
  staticCache.stopTimes.forEach(st => {
    if (!tripStopTimes[st.trip_id]) {
      tripStopTimes[st.trip_id] = [];
    }
    tripStopTimes[st.trip_id].push(st);
  });

  // Sort stop times by sequence
  Object.keys(tripStopTimes).forEach(tripId => {
    tripStopTimes[tripId].sort((a, b) => a.stop_sequence - b.stop_sequence);
  });

  const entities = [];

  vehicles.forEach((v, idx) => {
    // Use the original Tranzy trip_id to look up stop sequence
    // (staticCache.stopTimes comes from Tranzy API which uses base trip IDs)
    if (!v.trip_id || !tripStopTimes[v.trip_id]) return;

    const tripStops = tripStopTimes[v.trip_id];
    const trip = staticCache.trips.find(t => t.trip_id === v.trip_id);

    // Find closest stop to vehicle
    let closestStopIdx = 0;
    let minDistance = Infinity;

    tripStops.forEach((st, idx) => {
      const stop = staticCache.stops.find(s => s.stop_id === st.stop_id);
      if (stop) {
        const dist = haversineDistance(
          v.latitude, v.longitude,
          stop.stop_lat, stop.stop_lon
        );
        if (dist < minDistance) {
          minDistance = dist;
          closestStopIdx = idx;
        }
      }
    });

    // Generate stop time updates for remaining stops
    const stopTimeUpdates = [];
    const now = Math.floor(Date.now() / 1000);
    const speed = v.speed || 20; // km/h, default 20 if unknown
    let cumulativeTime = 0;

    for (let i = closestStopIdx; i < tripStops.length; i++) {
      const st = tripStops[i];
      const stop = staticCache.stops.find(s => s.stop_id === st.stop_id);

      if (stop && i > closestStopIdx) {
        const prevStop = staticCache.stops.find(s => s.stop_id === tripStops[i - 1].stop_id);
        if (prevStop) {
          const dist = haversineDistance(
            prevStop.stop_lat, prevStop.stop_lon,
            stop.stop_lat, stop.stop_lon
          );
          // Time = distance / speed (convert km/h to km/s)
          cumulativeTime += (dist / speed) * 3600;
        }
      }

      stopTimeUpdates.push({
        stopSequence: st.stop_sequence,
        stopId: String(st.stop_id),
        arrival: {
          time: now + Math.floor(cumulativeTime),
          delay: 0,
          uncertainty: 60 // 1 minute uncertainty
        },
        departure: {
          time: now + Math.floor(cumulativeTime) + 30, // 30 second dwell
          delay: 0,
          uncertainty: 60
        },
        scheduleRelationship: 0 // SCHEDULED
      });
    }

    if (stopTimeUpdates.length > 0) {
      entities.push({
        id: `trip_${v.trip_id}_${idx}`,
        tripUpdate: {
          trip: {
            tripId: mapToExpandedTripId(v.trip_id), // Map to time-expanded GTFS trip ID
            routeId: v.route_id ? String(v.route_id) : undefined,
            directionId: trip ? trip.direction_id : undefined
          },
          vehicle: {
            id: String(v.id || v.label),
            label: v.label || String(v.id)
          },
          stopTimeUpdate: stopTimeUpdates,
          timestamp: Math.floor(Date.now() / 1000)
        }
      });
    }
  });

  return {
    header: {
      gtfsRealtimeVersion: '2.0',
      incrementality: 0,
      timestamp: Math.floor(Date.now() / 1000)
    },
    entity: entities
  };
}

/**
 * Calculate haversine distance between two points (in km)
 */
function haversineDistance(lat1, lon1, lat2, lon2) {
  const R = 6371; // Earth's radius in km
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function toRad(deg) {
  return deg * (Math.PI / 180);
}

/**
 * Map a Tranzy trip_id to the time-expanded GTFS trip_id based on current hour
 * Tranzy: "43_0" -> GTFS: "43_0_X" where X is the hour index
 *
 * The hour index maps to startHours array:
 * Index 0 = 5:00, Index 1 = 6:00, ..., Index 18 = 23:00
 */
function mapToExpandedTripId(tranzyTripId) {
  if (!tranzyTripId) return undefined;

  // Get current hour in Bucharest timezone
  const now = new Date();
  const bucharestTime = new Date(now.toLocaleString('en-US', { timeZone: CONFIG.timezone }));
  const currentHour = bucharestTime.getHours();

  // Find the closest hour index that's <= current hour
  // startHours = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]
  let hourIndex = 0;
  for (let i = 0; i < CONFIG.startHours.length; i++) {
    if (CONFIG.startHours[i] <= currentHour) {
      hourIndex = i;
    } else {
      break;
    }
  }

  // If current hour is before 5 AM, use the last hour (23:00) from previous day
  // or the first hour (5:00) - depends on your preference
  if (currentHour < CONFIG.startHours[0]) {
    hourIndex = CONFIG.startHours.length - 1; // Use 23:00 trips for late night
  }

  return `${tranzyTripId}_${hourIndex}`;
}

/**
 * Encode feed to protobuf
 */
function encodeFeed(feed) {
  const FeedMessage = GtfsRealtimeBindings.transit_realtime.FeedMessage;
  const message = FeedMessage.fromObject(feed);
  return FeedMessage.encode(message).finish();
}

// ============ ROUTES ============

// Health check
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    vehicleCount: vehicleCache.data.length,
    lastUpdate: new Date(vehicleCache.timestamp).toISOString(),
    staticDataLoaded: staticCache.loaded
  });
});

// Vehicle positions (protobuf)
app.get('/gtfs-rt/vehicle-positions', async (req, res) => {
  const vehicles = await fetchVehicles();
  const feed = buildVehiclePositionsFeed(vehicles);
  const buffer = encodeFeed(feed);

  res.set('Content-Type', 'application/x-protobuf');
  res.send(Buffer.from(buffer));
});

// Vehicle positions (JSON for debugging)
app.get('/gtfs-rt/vehicle-positions.json', async (req, res) => {
  const vehicles = await fetchVehicles();
  const feed = buildVehiclePositionsFeed(vehicles);
  res.json(feed);
});

// Trip updates (protobuf)
app.get('/gtfs-rt/trip-updates', async (req, res) => {
  const vehicles = vehicleCache.data.length > 0 ? vehicleCache.data : await fetchVehicles();
  const feed = buildTripUpdatesFeed(vehicles);
  const buffer = encodeFeed(feed);

  res.set('Content-Type', 'application/x-protobuf');
  res.send(Buffer.from(buffer));
});

// Trip updates (JSON for debugging)
app.get('/gtfs-rt/trip-updates.json', async (req, res) => {
  const vehicles = vehicleCache.data.length > 0 ? vehicleCache.data : await fetchVehicles();
  const feed = buildTripUpdatesFeed(vehicles);
  res.json(feed);
});

// Raw vehicle data (for debugging)
app.get('/vehicles', (req, res) => {
  res.json(vehicleCache.data);
});

// ============ STARTUP ============

async function startServer() {
  console.log('Starting GTFS-RT Server...');

  // Load static data
  await fetchStaticData();

  // Initial vehicle fetch
  await fetchVehicles();

  // Start periodic updates
  setInterval(fetchVehicles, CONFIG.updateIntervalSeconds * 1000);

  // Refresh static data daily
  setInterval(fetchStaticData, 24 * 60 * 60 * 1000);

  app.listen(CONFIG.port, () => {
    console.log(`GTFS-RT Server running on port ${CONFIG.port}`);
    console.log(`Endpoints:`);
    console.log(`  - GET /health`);
    console.log(`  - GET /gtfs-rt/vehicle-positions`);
    console.log(`  - GET /gtfs-rt/vehicle-positions.json`);
    console.log(`  - GET /gtfs-rt/trip-updates`);
    console.log(`  - GET /gtfs-rt/trip-updates.json`);
  });
}

startServer();
