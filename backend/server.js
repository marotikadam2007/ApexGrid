const express = require('express');
const mysql = require('mysql2/promise');
const cors = require('cors');
const nodemailer = require('nodemailer');

const app = express();
app.use(cors());
app.use(express.json());

// MySQL Connection Pool (default XAMPP settings)
const pool = mysql.createPool({
  host: 'localhost',
  user: 'root',
  password: '',
  database: 'flood_monitor',
  waitForConnections: true,
  connectionLimit: 10
});

// Nodemailer Gmail Transporter
const SENDER_EMAIL = 'narutouzumaki143148@gmail.com';
const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: SENDER_EMAIL,
    pass: 'nyclcuwyojqupuqt'
  }
});

let stormActive = false;
let lastEmailSentAt = 0;            // 60-second anti-spam cooldown
const lastHardwarePing = {};        // Tracks live ESP32/Wokwi updates per location

function classifyRisk(rainfall, riverLevel, safeLevel, criticalLevel, drainagePct) {
  if (riverLevel >= criticalLevel || drainagePct >= 92 || rainfall >= 85) return 'Critical';
  if (riverLevel >= safeLevel || drainagePct >= 75 || rainfall >= 55) return 'High';
  if (riverLevel >= safeLevel * 0.78 || drainagePct >= 55 || rainfall >= 25) return 'Moderate';
  return 'Low';
}

function getRecommendation(risk, isPredicted) {
  if (risk === 'Critical' && !isPredicted) {
    return 'Evacuate low-lying wards immediately, open sluice gates, and deploy emergency rescue teams.';
  }
  if (risk === 'Critical' && isPredicted) {
    return 'Pre-critical warning: Pre-position rescue boats, start emergency drainage pumps, and alert residents now.';
  }
  if (risk === 'High') {
    return 'Activate standby drainage pumps, issue orange alert, and restrict traffic near bridges/underpasses.';
  }
  return 'Continue continuous monitoring.';
}

async function checkAndNotifyCitizens(loc, rainfall, riverLevel, drainagePct, currentRisk) {
  const critical = Number(loc.critical_water_level) || 5.2;
  const riverPct = (Number(riverLevel) / critical) * 100;
  const rainPct = (Number(rainfall) / 100) * 100;
  const drainPct = Number(drainagePct);
  const impactPct = Math.min(100, Math.round(Math.max(riverPct, rainPct, drainPct)));

  if (impactPct < 50) {
    return { impactPct, notified: 0 };
  }

  const now = Date.now();
  if (now - lastEmailSentAt < 60000) {
    const secsLeft = Math.ceil((60000 - (now - lastEmailSentAt)) / 1000);
    console.log(`[COOLDOWN] ${loc.name} at ${impactPct}% impact. Next alert allowed in ${secsLeft}s.`);
    return { impactPct, notified: 0, cooldown: true };
  }

  const [citizens] = await pool.query('SELECT full_name, phone, email FROM citizens');
  if (!citizens.length) {
    console.log(`[ALERT READY] ${loc.name} hit ${impactPct}% impact, but no citizens are registered yet.`);
    return { impactPct, notified: 0 };
  }

  lastEmailSentAt = now;
  let notifiedCount = 0;

  console.log(`\n🚨 [DISASTER IMPACT ${impactPct}%] Sending alerts for ${loc.name} to ${citizens.length} citizen(s)...`);

  for (const person of citizens) {
    try {
      await transporter.sendMail({
        from: `"ApexGrid Disaster Warning" <${SENDER_EMAIL}>`,
        to: person.email,
        subject: `⚠️ FLOOD WARNING (${impactPct}% Impact - ${currentRisk}) — ${loc.name}`,
        text:
          `Hello ${person.full_name},\n\n` +
          `ApexGrid Early Warning System has detected a ${impactPct}% disaster impact (${currentRisk} Risk) at ${loc.name}.\n\n` +
          `Live Sensor Telemetry:\n` +
          `- River Water Level: ${riverLevel} m (Critical: ${critical} m)\n` +
          `- Rainfall Intensity: ${rainfall} mm/hr\n` +
          `- Drainage Blockage: ${drainagePct}%\n\n` +
          `Recommended Action:\n${getRecommendation(currentRisk, false)}\n\n` +
          `Stay safe and move to higher ground if water continues rising.\n` +
          `— ApexGrid Virtual Disaster Warning System`
      });

      notifiedCount++;
      console.log(`   ✔ [EMAIL SENT] -> ${person.email} | [SMS SIMULATED] -> ${person.phone}`);
    } catch (mailErr) {
      console.error(`   ✖ [EMAIL FAILED] -> ${person.email}:`, mailErr.message);
    }
  }

  return { impactPct, notified: notifiedCount };
}

async function analyzeAndPredict(loc, rainfall, riverLevel, drainagePct) {
  const safe = Number(loc.safe_water_level);
  const critical = Number(loc.critical_water_level);
  const currentRisk = classifyRisk(rainfall, riverLevel, safe, critical, drainagePct);

  const [prevRows] = await pool.query(
    'SELECT river_level_m FROM sensor_readings WHERE location_id = ? ORDER BY timestamp DESC LIMIT 1',
    [loc.id]
  );

  let ratePerMin = 0;
  let trend = 'Stable';

  if (prevRows.length > 0) {
    const diffLevel = riverLevel - Number(prevRows[0].river_level_m);
    ratePerMin = diffLevel / (5 / 60);

    if (diffLevel >= 0.25) trend = 'Rising Fast';
    else if (diffLevel >= 0.05) trend = 'Rising';
    else if (diffLevel <= -0.05) trend = 'Falling';
  }

  const pressureBoost = (rainfall / 100) * 0.25 + (drainagePct / 100) * 0.2;
  const effectiveRisePerMin = Math.max(ratePerMin, 0) + (stormActive ? pressureBoost : 0);

  let timeToCriticalMins = null;
  let predictedRisk = currentRisk;
  const isElevated = stormActive || rainfall >= 35 || drainagePct >= 65 || riverLevel >= safe * 0.8;

  if (riverLevel >= critical) {
    timeToCriticalMins = 0;
    predictedRisk = 'Critical';
  } else if (isElevated && effectiveRisePerMin > 0.01) {
    const remaining = critical - riverLevel;
    timeToCriticalMins = Math.min(240, Math.max(5, Math.round(remaining / effectiveRisePerMin)));

    if (timeToCriticalMins <= 30) predictedRisk = 'Critical';
    else if (timeToCriticalMins <= 75) predictedRisk = 'High';
  }

  return { currentRisk, predictedRisk, timeToCriticalMins, trend };
}

async function storeReading(loc, rainfall, riverLevel, drainagePct, allowEmailAlert = false) {
  const { currentRisk, predictedRisk, timeToCriticalMins, trend } =
    await analyzeAndPredict(loc, rainfall, riverLevel, drainagePct);

  await pool.query(
    `INSERT INTO sensor_readings
     (location_id, rainfall_mm, river_level_m, drainage_pct, risk_level, predicted_risk, time_to_critical_mins, trend)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [loc.id, rainfall, riverLevel, drainagePct, currentRisk, predictedRisk, timeToCriticalMins, trend]
  );

  if (currentRisk === 'High' || currentRisk === 'Critical') {
    await pool.query(
      'INSERT INTO alerts (location_id, alert_type, risk_level, message, recommendation) VALUES (?, ?, ?, ?, ?)',
      [
        loc.id,
        'Threshold Breached',
        currentRisk,
        `${currentRisk} risk at ${loc.name}: River ${riverLevel}m (Critical: ${loc.critical_water_level}m), Rain ${rainfall}mm/hr, Drainage ${drainagePct}%.`,
        getRecommendation(currentRisk, false)
      ]
    );
  } else if (predictedRisk === 'Critical' && timeToCriticalMins !== null) {
    await pool.query(
      'INSERT INTO alerts (location_id, alert_type, risk_level, message, recommendation) VALUES (?, ?, ?, ?, ?)',
      [
        loc.id,
        'Pre-Critical Prediction',
        'High',
        `AI Warning at ${loc.name}: River is ${trend.toLowerCase()} and may hit critical threshold in ~${timeToCriticalMins} mins.`,
        getRecommendation('Critical', true)
      ]
    );
  }

  // Trigger citizen emails when allowed (Wokwi ESP32 input or active Storm Simulation)
  let alertStatus = { impactPct: 0, notified: 0 };
  if (allowEmailAlert) {
    alertStatus = await checkAndNotifyCitizens(loc, rainfall, riverLevel, drainagePct, currentRisk);
  }

  return { currentRisk, predictedRisk, ...alertStatus };
}

// Auto-simulator (generates readings every 5 seconds for locations without active hardware)
async function runSimulator() {
  try {
    const [locations] = await pool.query('SELECT * FROM locations');
    const now = Date.now();

    for (const loc of locations) {
      // If Wokwi/ESP32 sent data for this location in the last 15 seconds, let hardware control it
      if (lastHardwarePing[loc.id] && now - lastHardwarePing[loc.id] < 15000) {
        continue;
      }

      const safe = Number(loc.safe_water_level);
      const rainfall = Number((stormActive ? 60 + Math.random() * 45 : 5 + Math.random() * 20).toFixed(2));
      const riverLevel = Number((stormActive ? safe * (0.9 + Math.random() * 0.3) : safe * (0.45 + Math.random() * 0.25)).toFixed(2));
      const drainagePct = Math.floor(stormActive ? 72 + Math.random() * 26 : 25 + Math.random() * 30);

      await storeReading(loc, rainfall, riverLevel, drainagePct, stormActive);
    }
  } catch (err) {
    console.error('Simulator error:', err.message);
  }
}

setInterval(runSimulator, 5000);
runSimulator();

// --- API Routes ---

app.get('/', (req, res) => {
  res.json({
    status: 'ApexGrid Backend is running',
    stormActive,
    endpoints: [
      'GET /api/locations',
      'GET /api/readings',
      'GET /api/alerts',
      'GET /api/citizens',
      'POST /api/register',
      'POST /api/simulate-storm',
      'POST /api/sensor-data'
    ]
  });
});

// Citizen Registration
app.post('/api/register', async (req, res) => {
  const { full_name, phone, email } = req.body;
  if (!full_name || !phone || !email) {
    return res.status(400).json({ error: 'Name, phone number, and email are required.' });
  }

  try {
    await pool.query(
      'INSERT INTO citizens (full_name, phone, email) VALUES (?, ?, ?)',
      [full_name.trim(), phone.trim(), email.trim()]
    );
    console.log(`[NEW CITIZEN] Registered: ${full_name.trim()} (${email.trim()})`);
    res.status(201).json({
      message: 'Registered successfully! You will receive warning emails whenever disaster impact crosses 50%.'
    });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'This email is already registered for alerts.' });
    }
    res.status(500).json({ error: err.message });
  }
});

// View Registered Citizens
app.get('/api/citizens', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT id, full_name, phone, email, registered_at FROM citizens ORDER BY id DESC'
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/locations', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM locations');
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/readings', async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT r.*, l.name AS location_name, l.lat, l.lng, l.safe_water_level, l.critical_water_level
      FROM sensor_readings r
      JOIN locations l ON r.location_id = l.id
      ORDER BY r.timestamp DESC
      LIMIT 40
    `);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/alerts', async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT a.*, l.name AS location_name
      FROM alerts a
      JOIN locations l ON a.location_id = l.id
      ORDER BY a.created_at DESC
      LIMIT 20
    `);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/simulate-storm', (req, res) => {
  stormActive = req.body.active !== undefined ? Boolean(req.body.active) : !stormActive;
  res.json({
    stormActive,
    message: stormActive ? 'Cloudburst simulation started' : 'Simulation reset to normal'
  });
});

// Live Hardware / Wokwi ESP32 Input
app.post('/api/sensor-data', async (req, res) => {
  try {
    const { location_id, rainfall_mm, river_level_m, drainage_pct } = req.body;
    const [locs] = await pool.query('SELECT * FROM locations WHERE id = ?', [location_id]);
    if (!locs.length) return res.status(404).json({ error: 'Location not found' });

    lastHardwarePing[location_id] = Date.now();

    const result = await storeReading(
      locs[0],
      Number(rainfall_mm),
      Number(river_level_m),
      Number(drainage_pct),
      true // Always check 50%+ alert trigger for real/Wokwi sensor readings
    );

    res.status(201).json({ status: 'ok', ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(3000, '0.0.0.0', () => {
  console.log('ApexGrid Backend running on http://localhost:3000');
});