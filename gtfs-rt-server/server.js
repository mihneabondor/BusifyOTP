/**
 * GTFS-RT Server for Busify
 *
 * Fetches real-time vehicle positions from Tranzy API and serves them
 * in GTFS-Realtime format for OpenTripPlanner consumption.
 *
 * KEY DESIGN NOTE:
 * The GTFS uses trip IDs in the format: "{base_trip_id}_{service}_{index}"
 * where:
 *   - base_trip_id: e.g., "43_0" (route_id + direction)
 *   - service: "weekday", "saturday", or "sunday"
 *   - index: trip number for that service (based on timetable departure order)
 *
 * This server maps real-time vehicles to the closest scheduled trip by:
 * 1. Determining current service type (weekday/saturday/sunday)
 * 2. Finding trips that should be running near the current time
 * 3. Matching vehicles to those trips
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
  timetableUrl: 'https://orare.busify.ro/public/buses_detail.json'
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

// Cache for timetable data (from Busify)
let timetableCache = {
  data: null,
  tripSchedules: {}, // Maps base_trip_id -> { weekday: [...times], saturday: [...], sunday: [...] }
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

    console.log(`Static data loaded: ${trips.data.length} trips, ${routes.data.length} routes`);
  } catch (error) {
    console.error('Error fetching static data:', error.message);
  }
}

/**
 * Fetch timetable data from Busify and build schedule lookup
 */
async function fetchTimetableData() {
  try {
    const response = await axios.get(CONFIG.timetableUrl);
    timetableCache.data = response.data;

    // Build trip schedule lookup
    // Maps route short name -> departure times for each service
    const scheduleByRoute = {};

    for (const category of ['urbane', 'metropolitane', 'noapte']) {
      for (const bus of (response.data[category] || [])) {
        const routeName = bus.name;
        scheduleByRoute[routeName] = {
          weekday: [],
          saturday: [],
          sunday: []
        };

        // Parse weekday schedule (lv)
        if (bus.station?.lv?.lines) {
          scheduleByRoute[routeName].weekday = bus.station.lv.lines
            .map(([dep, arr]) => parseTimeToMinutes(dep))
            .filter(t => t !== null)
            .sort((a, b) => a - b);
        }

        // Parse saturday schedule (s)
        if (bus.station?.s?.lines) {
          scheduleByRoute[routeName].saturday = bus.station.s.lines
            .map(([dep, arr]) => parseTimeToMinutes(dep))
            .filter(t => t !== null)
            .sort((a, b) => a - b);
        }

        // Parse sunday schedule (d)
        if (bus.station?.d?.lines) {
          scheduleByRoute[routeName].sunday = bus.station.d.lines
            .map(([dep, arr]) => parseTimeToMinutes(dep))
            .filter(t => t !== null)
            .sort((a, b) => a - b);
        }
      }
    }

    // Now map route_id to trip schedules
    // We need to map Tranzy route_id -> route_short_name -> schedule
    const routeIdToShortName = {};
    staticCache.routes.forEach(r => {
      routeIdToShortName[r.route_id] = r.route_short_name;
    });

    // Build tripSchedules: base_trip_id -> schedules
    timetableCache.tripSchedules = {};
    staticCache.trips.forEach(t => {
      const routeShortName = routeIdToShortName[t.route_id];
      if (routeShortName && scheduleByRoute[routeShortName]) {
        timetableCache.tripSchedules[t.trip_id] = scheduleByRoute[routeShortName];
      }
    });

    timetableCache.loaded = true;
    console.log(`Timetable loaded: ${Object.keys(scheduleByRoute).length} routes with schedules`);
  } catch (error) {
    console.error('Error fetching timetable data:', error.message);
  }
}

/**
 * Parse time string (HH:MM) to minutes since midnight
 */
function parseTimeToMinutes(timeStr) {
  if (!timeStr || timeStr === 'Suspendat' || timeStr.includes('*')) {
    return null;
  }
  const [hours, minutes] = timeStr.split(':').map(Number);
  if (isNaN(hours) || isNaN(minutes)) return null;
  return hours * 60 + minutes;
}

/**
 * Get current service type based on day of week
 */
function getCurrentServiceType() {
  const now = new Date();
  const bucharestTime = new Date(now.toLocaleString('en-US', { timeZone: CONFIG.timezone }));
  const dayOfWeek = bucharestTime.getDay(); // 0 = Sunday, 6 = Saturday

  if (dayOfWeek === 0) return 'sunday';
  if (dayOfWeek === 6) return 'saturday';
  return 'weekday';
}

/**
 * Get current time in minutes since midnight (Bucharest timezone)
 */
function getCurrentTimeMinutes() {
  const now = new Date();
  const bucharestTime = new Date(now.toLocaleString('en-US', { timeZone: CONFIG.timezone }));
  return bucharestTime.getHours() * 60 + bucharestTime.getMinutes();
}

/**
 * Map a Tranzy trip_id to the GTFS trip_id based on current time and service
 *
 * Tranzy: "43_0" -> GTFS: "43_0_weekday_5" (where 5 is the trip index)
 *
 * Strategy:
 * 1. Get current service type (weekday/saturday/sunday)
 * 2. Get scheduled departure times for this trip's route
 * 3. Find the trip that should be running now (closest departure in the past)
 */
function mapToExpandedTripId(tranzyTripId, routeId) {
  if (!tranzyTripId) return undefined;

  const serviceType = getCurrentServiceType();
  const currentMinutes = getCurrentTimeMinutes();

  // Get schedule for this trip
  const schedule = timetableCache.tripSchedules[tranzyTripId];

  if (!schedule || !schedule[serviceType] || schedule[serviceType].length === 0) {
    // Fallback: use hour-based index for unmatched routes (legacy behavior)
    const now = new Date();
    const bucharestTime = new Date(now.toLocaleString('en-US', { timeZone: CONFIG.timezone }));
    const currentHour = bucharestTime.getHours();

    // Map hour to index (5AM = 0, 6AM = 1, ..., 23 = 18)
    let hourIndex = Math.max(0, currentHour - 5);
    if (hourIndex > 18) hourIndex = 18;
    if (currentHour < 5) hourIndex = 18; // Late night uses last trip

    return `${tranzyTripId}_${hourIndex}`;
  }

  const departures = schedule[serviceType];

  // Find the closest departure that's in the past or very recent
  // We allow up to 90 minutes since a trip can still be running
  let tripIndex = 0;
  for (let i = 0; i < departures.length; i++) {
    const depTime = departures[i];
    // Allow trips that departed up to 90 minutes ago
    if (depTime <= currentMinutes + 5) { // +5 minutes tolerance for slight delays
      tripIndex = i;
    } else {
      break;
    }
  }

  // Handle early morning (before first departure)
  if (currentMinutes < departures[0] - 5) {
    // Use last trip from previous day (or just the first one)
    tripIndex = 0;
  }

  return `${tranzyTripId}_${serviceType}_${tripIndex}`;
}

/**
 * Build GTFS-RT VehiclePositions feed
 */
function buildVehiclePositionsFeed(vehicles) {
  const entities = vehicles.map((v, idx) => {
    // Find trip info
    const trip = staticCache.trips.find(t => t.trip_id === v.trip_id);

    const entity = {
      id: `vehicle_${v.id || idx}`,
      vehicle: {
        trip: {
          tripId: mapToExpandedTripId(v.trip_id, v.route_id),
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
 */
function buildTripUpdatesFeed(vehicles) {
  // Group stop times by BASE trip ID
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
            tripId: mapToExpandedTripId(v.trip_id, v.route_id),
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
    staticDataLoaded: staticCache.loaded,
    timetableLoaded: timetableCache.loaded,
    currentService: getCurrentServiceType(),
    currentTimeMinutes: getCurrentTimeMinutes()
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

// Debug endpoint to check trip mapping
app.get('/debug/trip-mapping', (req, res) => {
  const vehicles = vehicleCache.data.slice(0, 10);
  const mappings = vehicles.map(v => ({
    vehicleId: v.id,
    tranzyTripId: v.trip_id,
    routeId: v.route_id,
    gtfsTripId: mapToExpandedTripId(v.trip_id, v.route_id),
    hasSchedule: !!(timetableCache.tripSchedules[v.trip_id])
  }));

  res.json({
    currentService: getCurrentServiceType(),
    currentTimeMinutes: getCurrentTimeMinutes(),
    currentTimeFormatted: `${Math.floor(getCurrentTimeMinutes() / 60)}:${(getCurrentTimeMinutes() % 60).toString().padStart(2, '0')}`,
    scheduledTripsCount: Object.keys(timetableCache.tripSchedules).length,
    mappings
  });
});

// ============ STARTUP ============

async function startServer() {
  console.log('Starting GTFS-RT Server...');

  // Load static data
  await fetchStaticData();

  // Load timetable data
  await fetchTimetableData();

  // Initial vehicle fetch
  await fetchVehicles();

  // Start periodic updates
  setInterval(fetchVehicles, CONFIG.updateIntervalSeconds * 1000);

  // Refresh static data daily
  setInterval(fetchStaticData, 24 * 60 * 60 * 1000);

  // Refresh timetable data daily
  setInterval(fetchTimetableData, 24 * 60 * 60 * 1000);

  app.listen(CONFIG.port, () => {
    console.log(`GTFS-RT Server running on port ${CONFIG.port}`);
    console.log(`Endpoints:`);
    console.log(`  - GET /health`);
    console.log(`  - GET /gtfs-rt/vehicle-positions`);
    console.log(`  - GET /gtfs-rt/vehicle-positions.json`);
    console.log(`  - GET /gtfs-rt/trip-updates`);
    console.log(`  - GET /gtfs-rt/trip-updates.json`);
    console.log(`  - GET /debug/trip-mapping`);
  });
}

startServer();
