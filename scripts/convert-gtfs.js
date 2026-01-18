#!/usr/bin/env node
/**
 * GTFS Converter for Busify
 *
 * Converts JSON data from Tranzy API combined with real timetable data
 * from Busify to create accurate GTFS feeds for OpenTripPlanner.
 *
 * Data sources:
 * - Tranzy API: routes, stops, shapes, stop sequences
 * - Busify timetable: actual departure/arrival times for each trip
 *
 * Key features:
 * - Uses real departure times from scraped timetables
 * - Interpolates intermediate stop times based on distance along route
 * - Supports weekday, Saturday, and Sunday schedules
 *
 * Usage: node convert-gtfs.js [--output ./data]
 */

const fs = require('fs');
const path = require('path');
const axios = require('axios');
const { execSync } = require('child_process');

// Configuration
const CONFIG = {
  tranzyApiKey: process.env.TRANZY_API_KEY || 'ksRfq3mejazGhBobQYkPrgAUfnFaClVcgTa0eIlJ',
  tranzyAgencyId: process.env.TRANZY_AGENCY_ID || '2',
  timetableUrl: 'https://orare.busify.ro/public/buses_detail.json',
  outputDir: path.join(__dirname, '..', 'data'),
  timezone: 'Europe/Bucharest'
};

// Parse command line arguments
const args = process.argv.slice(2);
const outputIndex = args.indexOf('--output');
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
 * Fetch timetable data from Busify
 */
async function fetchTimetable() {
  const response = await axios.get(CONFIG.timetableUrl);
  return response.data;
}

/**
 * Calculate distance between two coordinates in meters (Haversine formula)
 */
function haversineDistance(lat1, lon1, lat2, lon2) {
  const R = 6371000; // Earth's radius in meters
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * Calculate cumulative distances along a shape
 */
function calculateShapeDistances(shapePoints) {
  const sorted = shapePoints.sort((a, b) => a.shape_pt_sequence - b.shape_pt_sequence);
  let cumulative = 0;
  const distances = [{ ...sorted[0], cumulative_dist: 0 }];

  for (let i = 1; i < sorted.length; i++) {
    const dist = haversineDistance(
      sorted[i - 1].shape_pt_lat, sorted[i - 1].shape_pt_lon,
      sorted[i].shape_pt_lat, sorted[i].shape_pt_lon
    );
    cumulative += dist;
    distances.push({ ...sorted[i], cumulative_dist: cumulative });
  }

  return distances;
}

/**
 * Find the closest point on a shape to a given stop
 */
function findClosestShapePoint(stopLat, stopLon, shapeWithDistances) {
  let minDist = Infinity;
  let closestPoint = null;

  for (const pt of shapeWithDistances) {
    const dist = haversineDistance(stopLat, stopLon, pt.shape_pt_lat, pt.shape_pt_lon);
    if (dist < minDist) {
      minDist = dist;
      closestPoint = pt;
    }
  }

  return closestPoint;
}

/**
 * Calculate distances from first stop to each stop along the route
 */
function calculateStopDistances(tripStops, stopsMap, shapeWithDistances) {
  const sortedStops = tripStops.sort((a, b) => a.stop_sequence - b.stop_sequence);
  const stopDistances = [];

  for (const st of sortedStops) {
    const stop = stopsMap[st.stop_id];
    if (!stop) {
      console.warn(`  Warning: Stop ${st.stop_id} not found`);
      stopDistances.push({ ...st, distance_along_route: 0 });
      continue;
    }

    const closestPt = findClosestShapePoint(stop.stop_lat, stop.stop_lon, shapeWithDistances);
    stopDistances.push({
      ...st,
      stop_lat: stop.stop_lat,
      stop_lon: stop.stop_lon,
      stop_name: stop.stop_name,
      distance_along_route: closestPt ? closestPt.cumulative_dist : 0
    });
  }

  return stopDistances;
}

/**
 * Parse time string (HH:MM) to minutes since midnight
 */
function parseTime(timeStr) {
  if (!timeStr || timeStr === 'Suspendat' || timeStr.includes('*')) {
    return null;
  }
  const [hours, minutes] = timeStr.split(':').map(Number);
  if (isNaN(hours) || isNaN(minutes)) return null;
  return hours * 60 + minutes;
}

/**
 * Format minutes since midnight to GTFS time string (HH:MM:SS)
 * Handles times past midnight (e.g., 25:30:00 for 1:30 AM next day)
 */
function formatTime(minutes) {
  const hours = Math.floor(minutes / 60);
  const mins = Math.floor(minutes % 60);
  const secs = Math.round((minutes % 1) * 60);
  return `${hours.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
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
 * Match Tranzy routes with timetable data
 */
function matchRoutesWithTimetable(tranzyRoutes, timetableData) {
  const allTimetableRoutes = [];

  // Collect all routes from timetable categories
  for (const category of ['urbane', 'metropolitane', 'noapte']) {
    for (const bus of (timetableData[category] || [])) {
      allTimetableRoutes.push(bus);
    }
  }

  const matched = [];
  const unmatched = [];

  for (const route of tranzyRoutes) {
    const shortName = route.route_short_name;

    // Find matching timetable entry by route short name
    const timetable = allTimetableRoutes.find(t => t.name === shortName);

    if (timetable) {
      matched.push({ route, timetable });
    } else {
      unmatched.push(route);
    }
  }

  return { matched, unmatched };
}

/**
 * Generate trips and stop_times using real timetable data
 */
function generateTripsAndStopTimes(
  matched,
  unmatched,
  tranzyTrips,
  tranzyStopTimes,
  stopsMap,
  shapesMap
) {
  const tripsRows = [];
  const stopTimesRows = [];

  const serviceTypes = [
    { id: 'weekday', key: 'lv' },
    { id: 'saturday', key: 's' },
    { id: 'sunday', key: 'd' }
  ];

  // Process matched routes (with timetable data)
  for (const { route, timetable } of matched) {
    // Find trips for this route (usually 2: direction 0 and 1)
    const routeTrips = tranzyTrips.filter(t => t.route_id === route.route_id);

    if (routeTrips.length === 0) {
      console.warn(`  No trips found for route ${route.route_short_name}`);
      continue;
    }

    // Process each service type (weekday, saturday, sunday)
    for (const service of serviceTypes) {
      const schedule = timetable.station?.[service.key];
      if (!schedule || !schedule.lines || schedule.lines.length === 0) {
        continue;
      }

      const departures = schedule.lines;

      // Each departure has [departure_time, arrival_time]
      // departure_time is from first stop, arrival_time is at last stop
      for (let tripIdx = 0; tripIdx < departures.length; tripIdx++) {
        const [departureStr, arrivalStr] = departures[tripIdx];
        const departureMinutes = parseTime(departureStr);
        const arrivalMinutes = parseTime(arrivalStr);

        if (departureMinutes === null) {
          continue; // Skip suspended or invalid times
        }

        // Calculate trip duration
        let tripDuration;
        if (arrivalMinutes !== null && arrivalMinutes > departureMinutes) {
          tripDuration = arrivalMinutes - departureMinutes;
        } else if (arrivalMinutes !== null && arrivalMinutes < departureMinutes) {
          // Arrival is past midnight
          tripDuration = (arrivalMinutes + 24 * 60) - departureMinutes;
        } else {
          // Fallback: estimate based on number of stops (2 min per stop)
          const tripStopCount = tranzyStopTimes.filter(st => st.trip_id === routeTrips[0]?.trip_id).length;
          tripDuration = tripStopCount * 2;
        }

        // Process both directions
        for (const trip of routeTrips) {
          const tripId = `${trip.trip_id}_${service.id}_${tripIdx}`;

          // Add trip row
          tripsRows.push({
            route_id: route.route_id,
            service_id: service.id,
            trip_id: tripId,
            trip_headsign: trip.trip_headsign || '',
            direction_id: trip.direction_id || 0,
            block_id: '', // Leave empty to avoid interlining issues
            shape_id: trip.shape_id || ''
          });

          // Get stops for this trip
          const tripStops = tranzyStopTimes.filter(st => st.trip_id === trip.trip_id);

          if (tripStops.length === 0) {
            continue;
          }

          // Get shape for distance calculations
          const shapePoints = shapesMap[trip.shape_id] || [];
          let stopDistances;

          if (shapePoints.length > 0) {
            const shapeWithDistances = calculateShapeDistances(shapePoints);
            stopDistances = calculateStopDistances(tripStops, stopsMap, shapeWithDistances);
          } else {
            // Fallback: equal spacing
            stopDistances = tripStops.map((st, idx) => ({
              ...st,
              distance_along_route: idx
            }));
          }

          // Calculate total route distance
          const totalDistance = Math.max(...stopDistances.map(s => s.distance_along_route));

          // Generate stop times by interpolating based on distance
          for (const stop of stopDistances) {
            let timeAtStop;

            if (totalDistance > 0) {
              // Interpolate time based on distance proportion
              const proportion = stop.distance_along_route / totalDistance;
              timeAtStop = departureMinutes + (tripDuration * proportion);
            } else {
              // Fallback: equal time intervals
              const proportion = stop.stop_sequence / (stopDistances.length - 1 || 1);
              timeAtStop = departureMinutes + (tripDuration * proportion);
            }

            stopTimesRows.push({
              trip_id: tripId,
              arrival_time: formatTime(timeAtStop),
              departure_time: formatTime(timeAtStop),
              stop_id: stop.stop_id,
              stop_sequence: stop.stop_sequence,
              pickup_type: 0,
              drop_off_type: 0
            });
          }
        }
      }
    }
  }

  // Process unmatched routes (fallback to synthetic times)
  console.log(`  Generating synthetic times for ${unmatched.length} unmatched routes...`);

  const startHours = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23];

  for (const route of unmatched) {
    const routeTrips = tranzyTrips.filter(t => t.route_id === route.route_id);

    for (const trip of routeTrips) {
      const tripStops = tranzyStopTimes.filter(st => st.trip_id === trip.trip_id);

      if (tripStops.length === 0) continue;

      // Only generate weekday service for unmatched routes
      for (let hourIdx = 0; hourIdx < startHours.length; hourIdx++) {
        const startHour = startHours[hourIdx];
        const tripId = `${trip.trip_id}_${hourIdx}`;

        tripsRows.push({
          route_id: route.route_id,
          service_id: 'weekday',
          trip_id: tripId,
          trip_headsign: trip.trip_headsign || '',
          direction_id: trip.direction_id || 0,
          block_id: '',
          shape_id: trip.shape_id || ''
        });

        const sortedStops = tripStops.sort((a, b) => a.stop_sequence - b.stop_sequence);

        for (const st of sortedStops) {
          const minutesFromStart = st.stop_sequence * 2;
          const totalMinutes = startHour * 60 + minutesFromStart;
          const timeStr = formatTime(totalMinutes);

          stopTimesRows.push({
            trip_id: tripId,
            arrival_time: timeStr,
            departure_time: timeStr,
            stop_id: st.stop_id,
            stop_sequence: st.stop_sequence,
            pickup_type: 0,
            drop_off_type: 0
          });
        }
      }
    }
  }

  // Convert to CSV
  const tripsHeader = 'route_id,service_id,trip_id,trip_headsign,direction_id,block_id,shape_id';
  const tripsCsv = tripsRows.map(t =>
    `${t.route_id},${t.service_id},${t.trip_id},${t.trip_headsign},${t.direction_id},${t.block_id},${t.shape_id}`
  );

  const stopTimesHeader = 'trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type';
  const stopTimesCsv = stopTimesRows.map(st =>
    `${st.trip_id},${st.arrival_time},${st.departure_time},${st.stop_id},${st.stop_sequence},${st.pickup_type},${st.drop_off_type}`
  );

  return {
    trips: `${tripsHeader}\n${tripsCsv.join('\n')}\n`,
    stopTimes: `${stopTimesHeader}\n${stopTimesCsv.join('\n')}\n`,
    stats: {
      totalTrips: tripsRows.length,
      totalStopTimes: stopTimesRows.length,
      matchedRoutes: matched.length,
      unmatchedRoutes: unmatched.length
    }
  };
}

/**
 * Main conversion function
 */
async function convertToGTFS() {
  console.log('Starting GTFS conversion with real timetable data...');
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
    console.log('Fetching data from Tranzy API...');
    const [routes, trips, stops, stopTimes, shapes] = await Promise.all([
      fetchFromTranzy('routes'),
      fetchFromTranzy('trips'),
      fetchFromTranzy('stops'),
      fetchFromTranzy('stop_times'),
      fetchFromTranzy('shapes')
    ]);

    console.log(`  Tranzy: ${routes.length} routes, ${trips.length} trips, ${stops.length} stops, ${stopTimes.length} stop_times, ${shapes.length} shape points`);

    console.log('Fetching timetable data from Busify...');
    const timetable = await fetchTimetable();

    const timetableCount = ['urbane', 'metropolitane', 'noapte']
      .reduce((sum, cat) => sum + (timetable[cat]?.length || 0), 0);
    console.log(`  Timetable: ${timetableCount} routes`);

    // Create lookup maps
    const stopsMap = {};
    for (const s of stops) {
      stopsMap[s.stop_id] = s;
    }

    const shapesMap = {};
    for (const s of shapes) {
      if (!shapesMap[s.shape_id]) {
        shapesMap[s.shape_id] = [];
      }
      shapesMap[s.shape_id].push(s);
    }

    // Match routes with timetable
    console.log('Matching routes with timetable data...');
    const { matched, unmatched } = matchRoutesWithTimetable(routes, timetable);
    console.log(`  Matched: ${matched.length} routes`);
    console.log(`  Unmatched: ${unmatched.length} routes`);

    // Generate GTFS files
    console.log('Generating GTFS files...');

    // Agency
    fs.writeFileSync(path.join(gtfsDir, 'agency.txt'), generateAgency());
    console.log('  - agency.txt');

    // Routes
    fs.writeFileSync(path.join(gtfsDir, 'routes.txt'), convertRoutes(routes));
    console.log('  - routes.txt');

    // Stops
    fs.writeFileSync(path.join(gtfsDir, 'stops.txt'), convertStops(stops));
    console.log('  - stops.txt');

    // Shapes
    fs.writeFileSync(path.join(gtfsDir, 'shapes.txt'), convertShapes(shapes));
    console.log('  - shapes.txt');

    // Calendar
    fs.writeFileSync(path.join(gtfsDir, 'calendar.txt'), generateCalendar());
    console.log('  - calendar.txt');

    // Feed info
    fs.writeFileSync(path.join(gtfsDir, 'feed_info.txt'), generateFeedInfo());
    console.log('  - feed_info.txt');

    // Trips and stop_times (the main work)
    console.log('Generating trips and stop_times with real schedules...');
    const { trips: tripsContent, stopTimes: stopTimesContent, stats } = generateTripsAndStopTimes(
      matched,
      unmatched,
      trips,
      stopTimes,
      stopsMap,
      shapesMap
    );

    fs.writeFileSync(path.join(gtfsDir, 'trips.txt'), tripsContent);
    console.log(`  - trips.txt (${stats.totalTrips} trips)`);

    fs.writeFileSync(path.join(gtfsDir, 'stop_times.txt'), stopTimesContent);
    console.log(`  - stop_times.txt (${stats.totalStopTimes} stop times)`);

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
    console.log(`\nStatistics:`);
    console.log(`  - Routes with real timetables: ${stats.matchedRoutes}`);
    console.log(`  - Routes with synthetic times: ${stats.unmatchedRoutes}`);
    console.log(`  - Total trips: ${stats.totalTrips}`);
    console.log(`  - Total stop times: ${stats.totalStopTimes}`);
    console.log(`\nServices generated: weekday, saturday, sunday`);

  } catch (error) {
    console.error('Error during conversion:', error.message);
    if (error.response) {
      console.error('Response status:', error.response.status);
      console.error('Response data:', error.response.data);
    }
    process.exit(1);
  }
}

// Run conversion
convertToGTFS();
