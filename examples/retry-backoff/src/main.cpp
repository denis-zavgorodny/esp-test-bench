// retry-backoff: readings sent over HTTPS, retried with backoff.
//
// Once Wi-Fi is up, and then every 30 s, the board sends a reading:
// POST REPORT_URL with {"seq": <n>, "uptime": <s>}. A failed attempt (no
// connection, no answer within 3 s, or a status other than 2xx) is tried
// again 2 s, 4 s and 8 s after the attempt before it started; after the
// third retry the reading is dropped. Each reading gets the next seq,
// delivered or not, and the schedule does not move.

#include <Arduino.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>

#ifdef BENCH_BUILD
#include <esp_test_bench.h>
#define WIFI_SSID ETB_WIFI_SSID
#define WIFI_PASSWORD ETB_WIFI_PASSWORD
static const char *const ROOT_CA = ETB_CA_PEM;
#else
#include "secrets.h"
#endif

static const unsigned long PERIOD_MS = 30000;
static const unsigned long BACKOFF_MS[] = {2000, 4000, 8000};
static const int RETRIES = sizeof(BACKOFF_MS) / sizeof(BACKOFF_MS[0]);
static const uint16_t TIMEOUT_MS = 3000;

static bool send(unsigned seq) {
    WiFiClientSecure client;
    client.setCACert(ROOT_CA);
    client.setHandshakeTimeout(TIMEOUT_MS / 1000);
    HTTPClient http;
    http.setConnectTimeout(TIMEOUT_MS);
    http.setTimeout(TIMEOUT_MS);
    if (!http.begin(client, REPORT_URL)) return false;
    http.addHeader("Content-Type", "application/json");
    char body[48];
    snprintf(body, sizeof(body), "{\"seq\":%u,\"uptime\":%lu}", seq, millis() / 1000);
    const int code = http.POST(body);
    http.end();
    if (code > 0) Serial.printf("seq=%u -> %d\n", seq, code);
    else Serial.printf("seq=%u failed: %s\n", seq, HTTPClient::errorToString(code).c_str());
    return code >= 200 && code < 300;
}

static unsigned seq = 0;
static int attempt = 0;               // 0: the first try of this reading, then retries
static unsigned long nextReading = 0; // when the next reading is due
static unsigned long nextAttempt = 0; // when the next try of this reading is due
static bool pending = false;

void setup() {
    Serial.begin(115200);
    WiFi.mode(WIFI_STA);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    while (WiFi.status() != WL_CONNECTED) delay(100);
    Serial.println("Wi-Fi connected");
    nextReading = millis();
}

void loop() {
    const unsigned long now = millis();
    if (!pending && (long)(now - nextReading) >= 0) {
        seq++;
        pending = true;
        attempt = 0;
        nextAttempt = now;
        nextReading += PERIOD_MS;
    }
    if (pending && (long)(now - nextAttempt) >= 0) {
        const unsigned long started = now;
        if (send(seq)) {
            Serial.printf("seq=%u delivered\n", seq);
            pending = false;
        } else if (attempt == RETRIES) {
            Serial.printf("seq=%u dropped\n", seq);
            pending = false;
        } else {
            nextAttempt = started + BACKOFF_MS[attempt++];
        }
    }
    delay(10);
}
