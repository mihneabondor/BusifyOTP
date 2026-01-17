/**
 * OpenTripPlanner Client for BusifyServer
 *
 * This module provides a clean interface to interact with OpenTripPlanner API.
 * Copy this file to your BusifyServer project and use it to add OTP routing.
 *
 * Usage:
 * const otpClient = require('./otp-client');
 *
 * // Plan a trip
 * const itineraries = await otpClient.planTrip({
 *   from: { lat: 46.7712, lon: 23.5897 },
 *   to: { lat: 46.7833, lon: 23.6256 }
 * });
 */

const axios = require('axios');

// Configuration
const OTP_BASE_URL = process.env.OTP_URL || 'http://localhost:8080';
const DEFAULT_ROUTER = 'default';

/**
 * Plan a trip between two points
 *
 * @param {Object} options - Trip planning options
 * @param {Object} options.from - Origin {lat, lon} or address string
 * @param {Object} options.to - Destination {lat, lon} or address string
 * @param {string} options.mode - Transport modes (default: 'TRANSIT,WALK')
 * @param {Date} options.date - Travel date (default: now)
 * @param {Date} options.time - Travel time (default: now)
 * @param {boolean} options.arriveBy - Arrive by time? (default: false)
 * @param {number} options.numItineraries - Number of results (default: 5)
 * @param {number} options.maxWalkDistance - Max walk in meters (default: 2000)
 * @param {boolean} options.wheelchair - Wheelchair accessible? (default: false)
 * @returns {Promise<Object>} Trip plan with itineraries
 */
async function planTrip(options) {
  const {
    from,
    to,
    mode = 'TRANSIT,WALK',
    date,
    time,
    arriveBy = false,
    numItineraries = 5,
    maxWalkDistance = 2000,
    wheelchair = false
  } = options;

  // Format coordinates
  const fromPlace = typeof from === 'string' ? from : `${from.lat},${from.lon}`;
  const toPlace = typeof to === 'string' ? to : `${to.lat},${to.lon}`;

  // Format date/time
  const travelDate = date || new Date();
  const dateStr = travelDate.toISOString().split('T')[0];
  const timeStr = time
    ? (typeof time === 'string' ? time : time.toTimeString().split(' ')[0])
    : travelDate.toTimeString().split(' ')[0];

  try {
    const response = await axios.get(`${OTP_BASE_URL}/otp/routers/${DEFAULT_ROUTER}/plan`, {
      params: {
        fromPlace,
        toPlace,
        mode,
        date: dateStr,
        time: timeStr,
        arriveBy,
        numItineraries,
        maxWalkDistance,
        wheelchair,
        locale: 'ro'
      }
    });

    return formatTripPlan(response.data);
  } catch (error) {
    console.error('OTP planTrip error:', error.message);
    throw new Error(`Trip planning failed: ${error.message}`);
  }
}

/**
 * Get all stops from OTP
 */
async function getStops() {
  try {
    const response = await axios.get(
      `${OTP_BASE_URL}/otp/routers/${DEFAULT_ROUTER}/index/stops`
    );
    return response.data;
  } catch (error) {
    console.error('OTP getStops error:', error.message);
    throw error;
  }
}

/**
 * Get all routes from OTP
 */
async function getRoutes() {
  try {
    const response = await axios.get(
      `${OTP_BASE_URL}/otp/routers/${DEFAULT_ROUTER}/index/routes`
    );
    return response.data;
  } catch (error) {
    console.error('OTP getRoutes error:', error.message);
    throw error;
  }
}

/**
 * Get stop times at a specific stop
 */
async function getStopTimes(stopId, options = {}) {
  const { startTime, timeRange = 3600, numberOfDepartures = 10 } = options;

  try {
    const response = await axios.get(
      `${OTP_BASE_URL}/otp/routers/${DEFAULT_ROUTER}/index/stops/${stopId}/stoptimes`,
      {
        params: {
          startTime: startTime || Math.floor(Date.now() / 1000),
          timeRange,
          numberOfDepartures
        }
      }
    );
    return response.data;
  } catch (error) {
    console.error('OTP getStopTimes error:', error.message);
    throw error;
  }
}

/**
 * Get nearby stops from a location
 */
async function getNearbyStops(lat, lon, radius = 500) {
  try {
    const response = await axios.get(
      `${OTP_BASE_URL}/otp/routers/${DEFAULT_ROUTER}/index/stops`,
      {
        params: {
          lat,
          lon,
          radius
        }
      }
    );
    return response.data;
  } catch (error) {
    console.error('OTP getNearbyStops error:', error.message);
    throw error;
  }
}

/**
 * Check OTP health status
 */
async function healthCheck() {
  try {
    const response = await axios.get(`${OTP_BASE_URL}/otp/actuators/health`, {
      timeout: 5000
    });
    return { healthy: true, data: response.data };
  } catch (error) {
    return { healthy: false, error: error.message };
  }
}

/**
 * Format OTP response to a more user-friendly structure
 */
function formatTripPlan(data) {
  if (data.error) {
    return {
      success: false,
      error: {
        code: data.error.id,
        message: data.error.message || data.error.msg
      }
    };
  }

  const plan = data.plan;
  if (!plan || !plan.itineraries) {
    return {
      success: false,
      error: { message: 'No itineraries found' }
    };
  }

  return {
    success: true,
    from: {
      name: plan.from.name,
      lat: plan.from.lat,
      lon: plan.from.lon
    },
    to: {
      name: plan.to.name,
      lat: plan.to.lat,
      lon: plan.to.lon
    },
    date: plan.date,
    itineraries: plan.itineraries.map(formatItinerary)
  };
}

/**
 * Format a single itinerary
 */
function formatItinerary(itinerary) {
  return {
    duration: itinerary.duration, // seconds
    durationMinutes: Math.round(itinerary.duration / 60),
    startTime: new Date(itinerary.startTime).toISOString(),
    endTime: new Date(itinerary.endTime).toISOString(),
    walkTime: itinerary.walkTime,
    walkDistance: Math.round(itinerary.walkDistance),
    waitingTime: itinerary.waitingTime,
    transfers: itinerary.transfers,
    legs: itinerary.legs.map(formatLeg)
  };
}

/**
 * Format a single leg of the journey
 */
function formatLeg(leg) {
  const formatted = {
    mode: leg.mode,
    startTime: new Date(leg.startTime).toISOString(),
    endTime: new Date(leg.endTime).toISOString(),
    duration: leg.duration,
    durationMinutes: Math.round(leg.duration / 60),
    from: {
      name: leg.from.name,
      stopId: leg.from.stopId,
      lat: leg.from.lat,
      lon: leg.from.lon
    },
    to: {
      name: leg.to.name,
      stopId: leg.to.stopId,
      lat: leg.to.lat,
      lon: leg.to.lon
    },
    distance: Math.round(leg.distance),
    polyline: leg.legGeometry?.points
  };

  // Add transit-specific fields
  if (leg.mode !== 'WALK') {
    formatted.route = {
      id: leg.routeId,
      shortName: leg.routeShortName,
      longName: leg.routeLongName,
      color: leg.routeColor,
      type: leg.routeType
    };
    formatted.tripId = leg.tripId;
    formatted.headsign = leg.headsign;
    formatted.agencyName = leg.agencyName;
    formatted.realTime = leg.realTime || false;

    // Intermediate stops
    if (leg.intermediateStops) {
      formatted.intermediateStops = leg.intermediateStops.map(stop => ({
        name: stop.name,
        stopId: stop.stopId,
        arrival: new Date(stop.arrival).toISOString(),
        departure: new Date(stop.departure).toISOString()
      }));
    }
  }

  return formatted;
}

/**
 * Convert polyline to coordinates array for map display
 */
function decodePolyline(encoded) {
  if (!encoded) return [];

  const poly = [];
  let index = 0, lat = 0, lng = 0;

  while (index < encoded.length) {
    let b, shift = 0, result = 0;

    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);

    const dlat = ((result & 1) ? ~(result >> 1) : (result >> 1));
    lat += dlat;

    shift = 0;
    result = 0;

    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);

    const dlng = ((result & 1) ? ~(result >> 1) : (result >> 1));
    lng += dlng;

    poly.push([lat / 1e5, lng / 1e5]);
  }

  return poly;
}

module.exports = {
  planTrip,
  getStops,
  getRoutes,
  getStopTimes,
  getNearbyStops,
  healthCheck,
  decodePolyline,
  OTP_BASE_URL
};
