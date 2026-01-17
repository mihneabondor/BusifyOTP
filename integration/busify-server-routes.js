/**
 * Express Routes for OTP Integration
 *
 * Add these routes to your BusifyServer to enable OTP-powered routing.
 *
 * Usage in server.js:
 *   const otpRoutes = require('./otp-routes');
 *   app.use('/otp', otpRoutes);
 *
 * Or copy the individual route handlers.
 */

const express = require('express');
const router = express.Router();
const otpClient = require('./otp-client');

/**
 * GET /otp/plan
 *
 * Plan a trip using OpenTripPlanner
 *
 * Query params:
 *   - from: Origin as "lat,lon" or address
 *   - to: Destination as "lat,lon" or address
 *   - mode: Transport modes (default: TRANSIT,WALK)
 *   - date: Travel date YYYY-MM-DD (default: today)
 *   - time: Travel time HH:MM:SS (default: now)
 *   - arriveBy: true/false (default: false)
 *   - wheelchair: true/false (default: false)
 *
 * Example:
 *   /otp/plan?from=46.7712,23.5897&to=46.7833,23.6256
 */
router.get('/plan', async (req, res) => {
  const {
    from,
    to,
    mode = 'TRANSIT,WALK',
    date,
    time,
    arriveBy = 'false',
    wheelchair = 'false'
  } = req.query;

  if (!from || !to) {
    return res.status(400).json({
      success: false,
      error: { message: 'Missing required parameters: from, to' }
    });
  }

  try {
    // Parse coordinates
    const parseLocation = (str) => {
      if (str.includes(',') && !isNaN(str.split(',')[0])) {
        const [lat, lon] = str.split(',').map(Number);
        return { lat, lon };
      }
      return str; // Address string
    };

    const options = {
      from: parseLocation(from),
      to: parseLocation(to),
      mode,
      date: date ? new Date(date) : undefined,
      time: time || undefined,
      arriveBy: arriveBy === 'true',
      wheelchair: wheelchair === 'true'
    };

    const result = await otpClient.planTrip(options);
    res.json(result);
  } catch (error) {
    console.error('OTP plan error:', error);
    res.status(500).json({
      success: false,
      error: { message: error.message }
    });
  }
});

/**
 * GET /otp/stops
 *
 * Get all stops or nearby stops
 *
 * Query params:
 *   - lat, lon: Center point for nearby search
 *   - radius: Search radius in meters (default: 500)
 */
router.get('/stops', async (req, res) => {
  const { lat, lon, radius = 500 } = req.query;

  try {
    let stops;
    if (lat && lon) {
      stops = await otpClient.getNearbyStops(
        parseFloat(lat),
        parseFloat(lon),
        parseInt(radius)
      );
    } else {
      stops = await otpClient.getStops();
    }
    res.json(stops);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /otp/routes
 *
 * Get all routes from OTP
 */
router.get('/routes', async (req, res) => {
  try {
    const routes = await otpClient.getRoutes();
    res.json(routes);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /otp/stoptimes/:stopId
 *
 * Get upcoming departures at a stop
 *
 * Query params:
 *   - numberOfDepartures: Number of departures (default: 10)
 */
router.get('/stoptimes/:stopId', async (req, res) => {
  const { stopId } = req.params;
  const { numberOfDepartures = 10 } = req.query;

  try {
    const stopTimes = await otpClient.getStopTimes(stopId, {
      numberOfDepartures: parseInt(numberOfDepartures)
    });
    res.json(stopTimes);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /otp/health
 *
 * Check OTP service health
 */
router.get('/health', async (req, res) => {
  const health = await otpClient.healthCheck();
  res.status(health.healthy ? 200 : 503).json(health);
});

module.exports = router;

// ============================================================
// ALTERNATIVE: Standalone route handlers for direct integration
// ============================================================

/**
 * Add this to your existing server.js if you prefer not to use Express Router:
 *
 * const otpClient = require('./otp-client');
 *
 * app.get('/otp/plan', async (req, res) => {
 *   // ... same logic as above
 * });
 */
