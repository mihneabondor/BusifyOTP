#!/usr/bin/env node
/**
 * GTFS Converter for Busify
 *
 * Converts JSON data from Tranzy API to standard GTFS format
 * that OpenTripPlanner can use.
 *
 * KEY DESIGN NOTE:
 * Tranzy API only provides trip IDs like "43_0" (route_id + direction), without
 * actual arrival/departure times. To make OTP work, this script:
 *
 * 1. Creates "time-expanded" trips for each hourly departure (5AM to 11PM):
 *    - Original: "43_0" -> Expanded: "43_0_0", "43_0_1", ..., "43_0_18"
 *    - This gives OTP multiple trip instances throughout the day
 *
 * 2. Generates synthetic arrival/departure times:
 *    - Assumes 2-minute intervals between consecutive stops
 *    - These are placeholder schedules - real-time GTFS-RT updates will override them
 *
 * The GTFS-RT server (gtfs-rt-server/server.js) then:
 *    - Maps real-time vehicles to the correct expanded trip based on current hour
 *    - Provides actual ETAs based on vehicle position and speed
 *
 * Usage: node convert-gtfs.js [--source busify-server|tranzy] [--output ./data]
 */

const fs = require('fs');
const path = require('path');
const axios = require('axios');
const { execSync } = require('child_process');

// Configuration
const CONFIG = {
  busifyServerUrl: process.env.BUSIFY_SERVER_URL || 'http://localhost:3001',
  tranzyApiKey: process.env.TRANZY_API_KEY || 'ksRfq3mejazGhBobQYkPrgAUfnFaClVcgTa0eIlJ',
  tranzyAgencyId: process.env.TRANZY_AGENCY_ID || '2',
  outputDir: path.join(__dirname, '..', 'data'),
  timezone: 'Europe/Bucharest'
};

// Parse command line arguments
const args = process.argv.slice(2);
const sourceIndex = args.indexOf('--source');
const outputIndex = args.indexOf('--output');
const source = sourceIndex !== -1 ? args[sourceIndex + 1] : 'tranzy';
if (outputIndex !== -1) CONFIG.outputDir = args[outputIndex + 1];

/**
 * Fetch data from Tranzy API
 */
async function fetchFromTranzy(endpoint) {
  const response = await axios.get(`https://api.tranzy.ai/v1/opendata/${endpoint}`, {
    headers: {
      'X-Agency-Id': CONFIG.tranzyAgencyId,
      'Accept': 'application/json',
      'X-API-KEY': CONFIG.tranzyApiKey
    }
  });
  return response.data;
}

/**
 * Fetch data from BusifyServer
 */
async function fetchFromBusifyServer(endpoint) {
  const response = await axios.get(`${CONFIG.busifyServerUrl}/${endpoint}`);
  return response.data;
}

/**
 * Generate agency.txt content
 */
function generateAgency() {
  const header = 'agency_id,agency_name,agency_url,agency_timezone,agency_lang,agency_phone';
  const row = `2,CTP Cluj-Napoca,https://www.ctpcj.ro,${CONFIG.timezone},ro,+40264430917`;
  return `${header}\n${row}\n`;
}

/**
 * Convert routes JSON to routes.txt
 */
function convertRoutes(routes) {
  const header = 'route_id,agency_id,route_short_name,route_long_name,route_desc,route_type,route_color,route_text_color';
  const rows = routes.map(r => {
    const color = (r.route_color || '#f3513c').replace('#', '');
    // GTFS route_type: 0=Tram, 3=Bus, 11=Trolleybus
    return `${r.route_id},${r.agency_id || '2'},${r.route_short_name},${r.route_long_name || ''},${r.route_desc || ''},${r.route_type},${color},FFFFFF`;
  });
  return `${header}\n${rows.join('\n')}\n`;
}

/**
 * Convert stops JSON to stops.txt
 */
function convertStops(stops) {
  const header = 'stop_id,stop_code,stop_name,stop_desc,stop_lat,stop_lon,location_type,parent_station';
  const rows = stops.map(s => {
    const stopCode = s.stop_code || '';
    const stopName = (s.stop_name || '').replace(/,/g, ' ');
    return `${s.stop_id},${stopCode},${stopName},,${s.stop_lat},${s.stop_lon},${s.location_type || 0},`;
  });
  return `${header}\n${rows.join('\n')}\n`;
}

/**
 * Convert trips JSON to trips.txt
 * Note: Tranzy data has trips in the file that's actually named "routes" in BusifyServer
 */
function convertTrips(trips, serviceId = 'weekday') {
  const header = 'route_id,service_id,trip_id,trip_headsign,direction_id,block_id,shape_id';
  const rows = trips.map(t => {
    return `${t.route_id},${serviceId},${t.trip_id},${t.trip_headsign || ''},${t.direction_id || 0},${t.block_id || ''},${t.shape_id || ''}`;
  });
  return `${header}\n${rows.join('\n')}\n`;
}

/**
 * Convert stop_times JSON to stop_times.txt
 * Since Tranzy doesn't provide arrival/departure times, we generate synthetic times
 * based on stop sequence (assuming ~2 minutes between stops)
 */
function convertStopTimes(stopTimes, trips) {
  const header = 'trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type';

  // Group stop times by trip
  const tripStops = {};
  stopTimes.forEach(st => {
    if (!tripStops[st.trip_id]) {
      tripStops[st.trip_id] = [];
    }
    tripStops[st.trip_id].push(st);
  });

  const rows = [];

  // Generate times for each trip
  // We'll create multiple trips throughout the day (5:00 AM to 11:00 PM)
  const startHours = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23];

  Object.keys(tripStops).forEach(tripId => {
    const stops = tripStops[tripId].sort((a, b) => a.stop_sequence - b.stop_sequence);

    startHours.forEach((startHour, hourIndex) => {
      const actualTripId = `${tripId}_${hourIndex}`;

      stops.forEach((st, idx) => {
        // Assume 2 minutes between stops
        const minutesFromStart = idx * 2;
        const totalMinutes = startHour * 60 + minutesFromStart;
        const hours = Math.floor(totalMinutes / 60);
        const minutes = totalMinutes % 60;
        const timeStr = `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:00`;

        rows.push(`${actualTripId},${timeStr},${timeStr},${st.stop_id},${st.stop_sequence},0,0`);
      });
    });
  });

  return `${header}\n${rows.join('\n')}\n`;
}

/**
 * Generate expanded trips for stop_times (multiple departures per day)
 * Note: block_id is left empty since we don't have real block data and
 * sharing block_id across time-expanded trips causes OTP interline errors.
 */
function generateExpandedTrips(trips, serviceId = 'weekday') {
  const header = 'route_id,service_id,trip_id,trip_headsign,direction_id,block_id,shape_id';
  const rows = [];

  const startHours = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23];

  trips.forEach(t => {
    startHours.forEach((hour, hourIndex) => {
      const tripId = `${t.trip_id}_${hourIndex}`;
      // Leave block_id empty - we don't have real block data, and using the
      // original block_id causes "trip times not increasing" errors in OTP
      rows.push(`${t.route_id},${serviceId},${tripId},${t.trip_headsign || ''},${t.direction_id || 0},,${t.shape_id || ''}`);
    });
  });

  return `${header}\n${rows.join('\n')}\n`;
}

/**
 * Convert shapes JSON to shapes.txt
 */
function convertShapes(shapes) {
  const header = 'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence,shape_dist_traveled';
  const rows = shapes.map(s => {
    return `${s.shape_id},${s.shape_pt_lat},${s.shape_pt_lon},${s.shape_pt_sequence},`;
  });
  return `${header}\n${rows.join('\n')}\n`;
}

/**
 * Generate calendar.txt for service patterns
 */
function generateCalendar() {
  const header = 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date';
  const today = new Date();
  const startDate = today.toISOString().split('T')[0].replace(/-/g, '');
  const endDate = new Date(today.setFullYear(today.getFullYear() + 1)).toISOString().split('T')[0].replace(/-/g, '');

  const rows = [
    `weekday,1,1,1,1,1,0,0,${startDate},${endDate}`,
    `saturday,0,0,0,0,0,1,0,${startDate},${endDate}`,
    `sunday,0,0,0,0,0,0,1,${startDate},${endDate}`
  ];

  return `${header}\n${rows.join('\n')}\n`;
}

/**
 * Generate feed_info.txt
 */
function generateFeedInfo() {
  const header = 'feed_publisher_name,feed_publisher_url,feed_lang,feed_start_date,feed_end_date,feed_version';
  const today = new Date();
  const startDate = today.toISOString().split('T')[0].replace(/-/g, '');
  const endDate = new Date(today.setFullYear(today.getFullYear() + 1)).toISOString().split('T')[0].replace(/-/g, '');
  const version = today.toISOString().split('T')[0];

  return `${header}\nCTP Cluj-Napoca,https://www.ctpcj.ro,ro,${startDate},${endDate},${version}\n`;
}

/**
 * Main conversion function
 */
async function convertToGTFS() {
  console.log('Starting GTFS conversion...');
  console.log(`Source: ${source}`);
  console.log(`Output: ${CONFIG.outputDir}`);

  // Ensure output directory exists
  if (!fs.existsSync(CONFIG.outputDir)) {
    fs.mkdirSync(CONFIG.outputDir, { recursive: true });
  }

  const gtfsDir = path.join(CONFIG.outputDir, 'gtfs');
  if (!fs.existsSync(gtfsDir)) {
    fs.mkdirSync(gtfsDir, { recursive: true });
  }

  try {
    // Fetch data
    console.log('Fetching data...');
    let routes, trips, stops, stopTimes, shapes;

    if (source === 'tranzy') {
      [routes, trips, stops, stopTimes, shapes] = await Promise.all([
        fetchFromTranzy('routes'),
        fetchFromTranzy('trips'),
        fetchFromTranzy('stops'),
        fetchFromTranzy('stop_times'),
        fetchFromTranzy('shapes')
      ]);
    } else {
      // Fetch from BusifyServer (note: file naming is swapped in server)
      [routes, trips, stops, stopTimes, shapes] = await Promise.all([
        fetchFromBusifyServer('trips'),  // routes.json contains trips
        fetchFromBusifyServer('routes'), // trips.json contains routes
        fetchFromBusifyServer('stops'),
        fetchFromBusifyServer('stoptimes'),
        fetchFromBusifyServer('shapes')
      ]);
    }

    console.log(`Fetched: ${routes.length} routes, ${trips.length} trips, ${stops.length} stops, ${stopTimes.length} stop_times, ${shapes.length} shape points`);

    // Generate GTFS files
    console.log('Generating GTFS files...');

    // Agency
    fs.writeFileSync(path.join(gtfsDir, 'agency.txt'), generateAgency());
    console.log('  - agency.txt');

    // Routes (swap: trips data goes to routes.txt because Tranzy naming is confusing)
    fs.writeFileSync(path.join(gtfsDir, 'routes.txt'), convertRoutes(routes));
    console.log('  - routes.txt');

    // Stops
    fs.writeFileSync(path.join(gtfsDir, 'stops.txt'), convertStops(stops));
    console.log('  - stops.txt');

    // Trips (expanded with multiple departures)
    fs.writeFileSync(path.join(gtfsDir, 'trips.txt'), generateExpandedTrips(trips));
    console.log('  - trips.txt');

    // Stop times (with synthetic times)
    fs.writeFileSync(path.join(gtfsDir, 'stop_times.txt'), convertStopTimes(stopTimes, trips));
    console.log('  - stop_times.txt');

    // Shapes
    fs.writeFileSync(path.join(gtfsDir, 'shapes.txt'), convertShapes(shapes));
    console.log('  - shapes.txt');

    // Calendar
    fs.writeFileSync(path.join(gtfsDir, 'calendar.txt'), generateCalendar());
    console.log('  - calendar.txt');

    // Feed info
    fs.writeFileSync(path.join(gtfsDir, 'feed_info.txt'), generateFeedInfo());
    console.log('  - feed_info.txt');

    // Create zip file
    console.log('Creating gtfs.zip...');
    const zipPath = path.join(CONFIG.outputDir, 'gtfs.zip');

    // Remove old zip if exists
    if (fs.existsSync(zipPath)) {
      fs.unlinkSync(zipPath);
    }

    // Use system zip command
    execSync(`cd "${gtfsDir}" && zip -r "${zipPath}" *.txt`, { stdio: 'pipe' });

    console.log(`\nGTFS feed created successfully!`);
    console.log(`Output: ${zipPath}`);
    console.log(`\nNote: This GTFS feed uses synthetic times (departures every hour from 5AM-11PM,`);
    console.log(`2 minutes between stops). For accurate scheduling, obtain actual timetable data.`);

  } catch (error) {
    console.error('Error during conversion:', error.message);
    process.exit(1);
  }
}

// Run conversion
convertToGTFS();
