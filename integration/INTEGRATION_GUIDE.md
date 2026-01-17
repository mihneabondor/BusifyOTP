# BusifyServer + OTP Integration Guide

This guide explains how to integrate OpenTripPlanner routing into your existing BusifyServer.

## Quick Integration

### Step 1: Copy files to BusifyServer

```bash
cp integration/otp-client.js /path/to/BusifyServer/
cp integration/busify-server-routes.js /path/to/BusifyServer/otp-routes.js
```

### Step 2: Add routes to server.js

Add these lines to your `server.js`:

```javascript
// At the top with other requires
const otpRoutes = require('./otp-routes');

// After other app.use() calls
app.use('/otp', otpRoutes);
```

### Step 3: Set environment variable (optional)

```bash
# If OTP is not on localhost:8080
export OTP_URL=http://your-otp-server:8080
```

## API Endpoints

After integration, you'll have these new endpoints:

| Endpoint | Description |
|----------|-------------|
| `GET /otp/plan` | Plan a trip |
| `GET /otp/stops` | Get all or nearby stops |
| `GET /otp/routes` | Get all routes |
| `GET /otp/stoptimes/:stopId` | Get departures at stop |
| `GET /otp/health` | OTP health check |

## Example Usage

### Plan a Trip

```bash
# From Piata Unirii to Iulius Mall
curl "http://localhost:3001/otp/plan?from=46.7712,23.5897&to=46.7833,23.6256"
```

Response:
```json
{
  "success": true,
  "from": { "name": "Origin", "lat": 46.7712, "lon": 23.5897 },
  "to": { "name": "Destination", "lat": 46.7833, "lon": 23.6256 },
  "itineraries": [
    {
      "durationMinutes": 25,
      "transfers": 0,
      "legs": [
        {
          "mode": "WALK",
          "durationMinutes": 5,
          "from": { "name": "Origin" },
          "to": { "name": "Piata Unirii" }
        },
        {
          "mode": "BUS",
          "route": { "shortName": "24", "longName": "..." },
          "headsign": "Iulius Mall",
          "durationMinutes": 15,
          "realTime": true
        },
        {
          "mode": "WALK",
          "durationMinutes": 5
        }
      ]
    }
  ]
}
```

### Get Nearby Stops

```bash
curl "http://localhost:3001/otp/stops?lat=46.7712&lon=23.5897&radius=300"
```

### Get Departures at Stop

```bash
curl "http://localhost:3001/otp/stoptimes/123?numberOfDepartures=5"
```

## Replacing Google Directions

Your existing `/destinatii` endpoint uses Google Directions API. Here's how to use OTP instead:

### Option A: Add new endpoint alongside existing

Keep `/destinatii` for Google, add `/otp/plan` for OTP.

### Option B: Replace `/destinatii` with OTP

Modify `server.js`:

```javascript
// Old Google-based endpoint
// app.get('/destinatii', async (req, res) => { ... });

// New OTP-based endpoint
app.get('/destinatii', async (req, res) => {
  const { origin, destination } = req.query;

  try {
    const result = await otpClient.planTrip({
      from: origin,
      to: destination,
      mode: 'TRANSIT,WALK'
    });

    // Transform to match your existing response format
    if (result.success && result.itineraries.length > 0) {
      const itinerary = result.itineraries[0];
      res.json({
        routes: [{
          legs: [{
            steps: itinerary.legs.map(leg => ({
              travel_mode: leg.mode,
              duration: { value: leg.duration },
              distance: { value: leg.distance },
              html_instructions: formatInstruction(leg),
              polyline: { points: leg.polyline }
            })),
            duration: { value: itinerary.duration },
            distance: { value: itinerary.walkDistance }
          }]
        }]
      });
    } else {
      res.json({ routes: [] });
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

function formatInstruction(leg) {
  if (leg.mode === 'WALK') {
    return `Walk to ${leg.to.name}`;
  } else {
    return `Take ${leg.route.shortName} towards ${leg.headsign}`;
  }
}
```

## Frontend Integration

Update your React frontend to use the new endpoints:

```javascript
// DestinatiiToast.js or similar
async function getDirections(from, to) {
  const response = await fetch(
    `${API_URL}/otp/plan?from=${from.lat},${from.lng}&to=${to.lat},${to.lng}`
  );
  const data = await response.json();

  if (data.success) {
    return data.itineraries;
  }
  throw new Error(data.error?.message || 'No route found');
}
```

## Displaying Real-time Data

OTP with GTFS-RT integration provides real-time vehicle positions. The response includes:

```javascript
{
  "mode": "BUS",
  "realTime": true,  // Indicates real-time data available
  "route": {
    "shortName": "24"
  },
  // Arrival times reflect real-time predictions
}
```

## Troubleshooting

### OTP not responding
```bash
# Check OTP health
curl http://localhost:8080/otp/actuators/health

# Check Docker containers
docker compose ps
docker compose logs otp
```

### No routes found
- Ensure GTFS data is loaded correctly
- Check that OSM data covers your area
- Verify coordinates are within the coverage area

### Real-time not working
```bash
# Check GTFS-RT server
curl http://localhost:8081/health
curl http://localhost:8081/gtfs-rt/vehicle-positions.json
```
