// night-light: a lamp on GPIO2 that is on from 20:00 to 06:00, Kyiv time.
//
// The board gets the time from pool.ntp.org over SNTP and keeps the schedule
// in local time, summer time included (EET, UTC+2 / EEST, UTC+3). Until it
// knows the time, the lamp stays off: a board that took 1970 for the truth
// would light it at the wrong hours. Every switch is logged with the local
// time it happened at.

#include <Arduino.h>
#include <WiFi.h>
#include <time.h>

#ifdef BENCH_BUILD
#include <esp_test_bench.h>
#define WIFI_SSID ETB_WIFI_SSID
#define WIFI_PASSWORD ETB_WIFI_PASSWORD
#else
#include "secrets.h"
#endif

static const int LAMP_PIN = 2;
static const char *const NTP_SERVER = "pool.ntp.org";
static const char *const TIME_ZONE = "EET-2EEST,M3.5.0/3,M10.5.0/4";  // Europe/Kyiv
static const int ON_HOUR = 20;
static const int OFF_HOUR = 6;
/** Any earlier clock has not been set: the board starts at 1970. */
static const time_t TIME_KNOWN_AFTER = 1700000000;

static bool timeKnown = false;
static bool lampOn = false;
static unsigned long nextCheck = 0;

static void logLocal(const char *what, const struct tm &local) {
    Serial.printf("%04d-%02d-%02d %02d:%02d:%02d %s\n", local.tm_year + 1900, local.tm_mon + 1, local.tm_mday,
                  local.tm_hour, local.tm_min, local.tm_sec, what);
}

void setup() {
    Serial.begin(115200);
    pinMode(LAMP_PIN, OUTPUT);
    digitalWrite(LAMP_PIN, LOW);
    WiFi.mode(WIFI_STA);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    while (WiFi.status() != WL_CONNECTED) delay(100);
    Serial.println("Wi-Fi connected");
    configTzTime(TIME_ZONE, NTP_SERVER);
    Serial.println("waiting for the time");
}

void loop() {
    const unsigned long now = millis();
    if ((long)(now - nextCheck) < 0) {
        delay(10);
        return;
    }
    nextCheck = now + 1000;

    const time_t t = time(nullptr);
    if (t < TIME_KNOWN_AFTER) return;
    struct tm local;
    localtime_r(&t, &local);
    if (!timeKnown) {
        timeKnown = true;
        logLocal("time set", local);
    }
    const bool on = local.tm_hour >= ON_HOUR || local.tm_hour < OFF_HOUR;
    if (on != lampOn || digitalRead(LAMP_PIN) != on) {
        lampOn = on;
        digitalWrite(LAMP_PIN, on ? HIGH : LOW);
        logLocal(on ? "lamp on" : "lamp off", local);
    }
}
