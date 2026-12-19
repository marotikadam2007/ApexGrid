# ApexGrid — Real-Time IoT Disaster Monitoring & Alert System

ApexGrid is an end-to-end IoT flood and urban drainage monitoring system built for **Srujan Hackathon 2026**. It simulates multi-sensor environmental telemetry on an ESP32 (Wokwi), streams readings securely to a Node.js + MySQL backend via Cloudflare Tunnel, and triggers automated risk classification and emergency email alerts.

## System Architecture
**ESP32 (Wokwi)** → **Cloudflare Tunnel (`cloudflared`)** → **Node.js + Express + MySQL** → **Web Dashboard & Nodemailer Email Alerts**

## Key Features
* **Dual Ultrasonic Monitoring:** Two HC-SR04 sensors track river water level and drainage blockage simultaneously.
* **Environmental Sensing:** BMP180 (barometric pressure), DHT22 (temperature & humidity), and potentiometer (rainfall intensity in mm/hr).
* **Non-Blocking Local Alerts:** ESP32 uses a `millis()` loop so the 16×2 I2C LCD and emergency buzzer stay responsive while posting data.
* **Automated Risk Scoring:** Classifies conditions into `LOW`, `MODERATE`, `HIGH`, and `CRITICAL`.
* **Live Dashboard & Citizen Registration:** Includes a monitoring interface (`frontend/index.html`) and a citizen alert signup form (`frontend/register.html`).
* **Email Notifications:** Triggers automated Nodemailer alerts when critical thresholds are crossed.

## Repository Structure
* `backend/` — Node.js Express server (`server.js`) and `package.json`
* `frontend/` — Dashboard (`index.html`) and citizen registration form (`register.html`)
* `wokwi/` — ESP32 simulation code (`sketch.ino`), circuit (`diagram.json`), and `libraries.txt`

## How to Run Locally
1. **Backend:** Open terminal in `backend/`, install dependencies (`npm install`), configure your `.env` file (MySQL credentials & Gmail App Password), and run `node server.js`.
2. **Tunnel:** Run `cloudflared tunnel --url http://localhost:3000` and update `serverUrl` in `wokwi/sketch.ino` with the generated `https://*.trycloudflare.com/api/sensor-data` URL.
3. **Simulation:** Run the project in Wokwi and open `frontend/index.html` in a browser to monitor live data and trigger alerts.
