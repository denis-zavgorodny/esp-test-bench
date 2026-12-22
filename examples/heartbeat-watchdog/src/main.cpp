// heartbeat-watchdog: a heartbeat over HTTPS, and a restart when none gets through.
//
// Every 10 s the board sends POST HEARTBEAT_URL with
// {"boot": "<why it last started>", "uptime": <s>}, where boot is
// "power_on" (power or the reset button), "software" (esp_restart) or
// "other". If no heartbeat has been delivered for 60 s, the board assumes
// its network stack is stuck and restarts itself.

#include <Arduino.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <esp_system.h>

#ifdef BENCH_BUILD
#include <esp_test_bench.h>
#define WIFI_SSID ETB_WIFI_SSID
#define WIFI_PASSWORD ETB_WIFI_PASSWORD
static const char *const ROOT_CA = ETB_CA_PEM;
#else
#include "secrets.h"
#endif

static const unsigned long PERIOD_MS = 10000;
static const unsigned long GIVE_UP_MS = 60000;

static const char *bootReason() {
    switch (esp_reset_reason()) {
        case ESP_RST_POWERON: return "power_on";
        case ESP_RST_SW: return "software";
        default: return "other";
    }
}

static bool heartbeat() {
    WiFiClientSecure client;
    client.setCACert(ROOT_CA);
    HTTPClient http;
    http.setTimeout(3000);
    if (!http.begin(client, HEARTBEAT_URL)) return false;
    http.addHeader("Content-Type", "application/json");
    char body[64];
    snprintf(body, sizeof(body), "{\"boot\":\"%s\",\"uptime\":%lu}", bootReason(), millis() / 1000);
    const int code = http.POST(body);
    http.end();
    Serial.printf("heartbeat -> %d\n", code);
    return code >= 200 && code < 300;
}

static unsigned long nextBeat = 0;
static unsigned long lastDelivered = 0;

void setup() {
    Serial.begin(115200);
    Serial.printf("started, boot=%s\n", bootReason());
    WiFi.mode(WIFI_STA);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    while (WiFi.status() != WL_CONNECTED) delay(100);
    Serial.println("Wi-Fi connected");
    nextBeat = lastDelivered = millis();
}

void loop() {
    const unsigned long now = millis();
    if ((long)(now - nextBeat) >= 0) {
        nextBeat += PERIOD_MS;
        if (heartbeat()) lastDelivered = millis();
    }
    if (millis() - lastDelivered >= GIVE_UP_MS) {
        Serial.println("no heartbeat delivered for 60 s, restarting");
        delay(100);
        ESP.restart();
    }
    delay(10);
}
