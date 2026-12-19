#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <Adafruit_BMP085.h>
#include <DHT.h>

// Wokwi Virtual Wi-Fi
const char* ssid = "Wokwi-GUEST";
const char* password = "";

// Your live Cloudflare Tunnel HTTPS URL -> Node.js Backend
const char* serverUrl = "https://bird-such-widely-riding.trycloudflare.com/api/sensor-data";

// 1st HC-SR04: River Water Level
const int RIVER_TRIG = 5;
const int RIVER_ECHO = 18;

// 2nd HC-SR04: Drainage Blockage / Water Level
const int DRAIN_TRIG = 16;
const int DRAIN_ECHO = 17;

// Remaining Sensors & Outputs
const int RAIN_PIN = 34;     // Potentiometer (Rainfall mm/hr)
const int DHT_PIN = 4;       // DHT22 (Temp & Humidity)
const int BUZZER_PIN = 25;   // Emergency Alert Buzzer

#define DHTTYPE DHT22
DHT dht(DHT_PIN, DHTTYPE);
Adafruit_BMP085 bmp;
LiquidCrystal_I2C lcd(0x27, 16, 2);

unsigned long lastSensorUpdate = 0;
unsigned long lastBackendSend = 0;
String lastStatus = "Idle";

// Shared live values
float riverLevel = 0.5;
int drainagePct = 10;
float rainfall = 0;
float pressureHpa = 1013.0;
String risk = "LOW";

void setup() {
  Serial.begin(115200);
  Wire.begin(21, 22);

  pinMode(RIVER_TRIG, OUTPUT);
  pinMode(RIVER_ECHO, INPUT);
  pinMode(DRAIN_TRIG, OUTPUT);
  pinMode(DRAIN_ECHO, INPUT);
  pinMode(BUZZER_PIN, OUTPUT);

  dht.begin();
  lcd.init();
  lcd.backlight();

  if (!bmp.begin()) {
    Serial.println("BMP180 not found! Check SDA/SCL wiring.");
    lcd.setCursor(0, 0);
    lcd.print("BMP180 Error!");
    while (1);
  }

  lcd.setCursor(0, 0);
  lcd.print("Connecting WiFi");
  WiFi.begin(ssid, password, 6);
  while (WiFi.status() != WL_CONNECTED) {
    delay(300);
    Serial.print(".");
  }
  Serial.println("\nWiFi Connected! Linking to ApexGrid Backend...");

  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print("ApexGrid Online");
  lcd.setCursor(0, 1);
  lcd.print("Dual HC-SR04 OK");
  delay(800);
  lcd.clear();
}

float readDistanceCm(int trigPin, int echoPin) {
  digitalWrite(trigPin, LOW);
  delayMicroseconds(2);
  digitalWrite(trigPin, HIGH);
  delayMicroseconds(10);
  digitalWrite(trigPin, LOW);

  long duration = pulseIn(echoPin, HIGH, 15000);
  if (duration == 0) return -1;
  return duration * 0.0343 / 2.0;
}

float readRiverLevelMeters() {
  float distanceCm = readDistanceCm(RIVER_TRIG, RIVER_ECHO);
  if (distanceCm < 0) return 0.5;
  float level = 6.5 - (distanceCm / 100.0);
  if (level < 0.5) level = 0.5;
  if (level > 6.5) level = 6.5;
  return level;
}

int readDrainagePercent() {
  float distanceCm = readDistanceCm(DRAIN_TRIG, DRAIN_ECHO);
  if (distanceCm < 0) return 10;
  int pct = map((long)distanceCm, 200, 20, 10, 100);
  if (pct < 10) pct = 10;
  if (pct > 100) pct = 100;
  return pct;
}

String getRisk(float rain, float river, int drain, float pressure) {
  if (river >= 5.2 || drain >= 92 || rain >= 85) return "CRITICAL";
  if (river >= 4.5 || drain >= 75 || rain >= 55 || pressure < 990.0) return "HIGH";
  if (river >= 3.5 || drain >= 55 || rain >= 25 || pressure < 1000.0) return "MODERATE";
  return "LOW";
}

void loop() {
  unsigned long now = millis();

  // 1) Fast local loop: Sensors, Buzzer & LCD every 200ms (instant response)
  if (now - lastSensorUpdate >= 200) {
    lastSensorUpdate = now;

    riverLevel = readRiverLevelMeters();
    drainagePct = readDrainagePercent();
    rainfall = map(analogRead(RAIN_PIN), 0, 4095, 0, 120);
    pressureHpa = bmp.readPressure() / 100.0;
    risk = getRisk(rainfall, riverLevel, drainagePct, pressureHpa);

    if (risk == "CRITICAL") {
      tone(BUZZER_PIN, 1500, 180);
    } else if (risk == "HIGH") {
      tone(BUZZER_PIN, 1000, 100);
    } else {
      noTone(BUZZER_PIN);
    }

    lcd.setCursor(0, 0);
    lcd.print("R:"); lcd.print(riverLevel, 1);
    lcd.print("m D:"); lcd.print(drainagePct); lcd.print("%   ");
    lcd.setCursor(0, 1);
    lcd.print("P:"); lcd.print((int)pressureHpa);
    lcd.print(" "); lcd.print(risk); lcd.print("     ");
  }

  // 2) Send to Backend every 5 seconds with a short 1.5s timeout
  if (now - lastBackendSend >= 5000) {
    lastBackendSend = now;
    yield();

    if (WiFi.status() == WL_CONNECTED) {
      WiFiClientSecure client;
      client.setInsecure();

      HTTPClient http;
      http.setTimeout(1500);
      http.begin(client, serverUrl);
      http.addHeader("Content-Type", "application/json");

      String payload = "{\"location_id\":1,"
                       "\"rainfall_mm\":" + String(rainfall, 1) + ","
                       "\"river_level_m\":" + String(riverLevel, 2) + ","
                       "\"drainage_pct\":" + String(drainagePct) + "}";

      int httpCode = http.POST(payload);
      lastStatus = "HTTP " + String(httpCode);
      http.end();
    } else {
      lastStatus = "No WiFi";
    }

    Serial.print("River: "); Serial.print(riverLevel, 2);
    Serial.print("m | Drain: "); Serial.print(drainagePct);
    Serial.print("% | Rain: "); Serial.print(rainfall, 1);
    Serial.print("mm/h | Risk: "); Serial.print(risk);
    Serial.print(" | Backend: "); Serial.println(lastStatus);
  }
}