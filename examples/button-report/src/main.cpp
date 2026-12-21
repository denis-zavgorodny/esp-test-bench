// button-report: the esp-test-bench example firmware.
//
// Every press of the button on GPIO4 is counted and reported to a server:
// POST REPORT_URL with {"count": <presses so far>}. A failed report is tried
// once more a second later. The LED on GPIO2 is on while Wi-Fi is connected.
//
// Reports run in a task of their own, so the button is read all the time,
// also while a report (about a second of TLS) is on its way.
//
// Wiring: the button connects GPIO4 to GND (the internal pull-up holds it
// high when released); the LED (with its resistor) goes from GPIO2 to GND.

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

static const int BUTTON_PIN = 4;
static const int LED_PIN = 2;
static const unsigned long DEBOUNCE_MS = 50;
static const unsigned long RETRY_MS = 1000;

static void logLine(const char *format, ...) {
    char text[160];
    va_list args;
    va_start(args, format);
    vsnprintf(text, sizeof(text), format, args);
    va_end(args);
    Serial.printf("[%8lu] %s\n", millis(), text);
}

// --- button: a level counts once it has been stable for DEBOUNCE_MS

static bool stableLevel = false;
static bool lastRead = false;
static unsigned long lastChange = 0;

/** True once per press, when the debounced button goes down. */
static bool pressed() {
    const bool level = digitalRead(BUTTON_PIN) == LOW;  // pressed
    const unsigned long now = millis();
    if (level != lastRead) {
        lastRead = level;
        lastChange = now;
    }
    if (level != stableLevel && now - lastChange >= DEBOUNCE_MS) {
        stableLevel = level;
        return level;
    }
    return false;
}

// --- reports: the newest count waits in a one-slot queue for the report task

static QueueHandle_t reportQueue;

static bool report(unsigned count) {
    WiFiClientSecure client;
    client.setCACert(ROOT_CA);
    HTTPClient http;
    if (!http.begin(client, REPORT_URL)) {
        logLine("report: bad URL");
        return false;
    }
    http.addHeader("Content-Type", "application/json");
    char body[32];
    snprintf(body, sizeof(body), "{\"count\":%u}", count);
    const int code = http.POST(body);
    http.end();
    if (code >= 200 && code < 300) {
        logLine("report count=%u -> %d", count, code);
        return true;
    }
    if (code > 0) logLine("report count=%u -> %d", count, code);
    else logLine("report count=%u failed: %s", count, HTTPClient::errorToString(code).c_str());
    return false;
}

static unsigned presses = 0;

static void reportTask(void *) {
    for (;;) {
        unsigned count;
        xQueueReceive(reportQueue, &count, portMAX_DELAY);
        while (WiFi.status() != WL_CONNECTED) vTaskDelay(pdMS_TO_TICKS(100));
        if (report(count)) continue;
        vTaskDelay(pdMS_TO_TICKS(RETRY_MS));
        if (!report(count)) logLine("report count=%u given up", count);
    }
}

void setup() {
    Serial.begin(115200);
    pinMode(BUTTON_PIN, INPUT_PULLUP);
    pinMode(LED_PIN, OUTPUT);
    digitalWrite(LED_PIN, LOW);
    stableLevel = lastRead = digitalRead(BUTTON_PIN) == LOW;
    logLine("Started");

    reportQueue = xQueueCreate(1, sizeof(unsigned));
    xTaskCreatePinnedToCore(reportTask, "report", 8192, nullptr, 1, nullptr, 0);

    WiFi.mode(WIFI_STA);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}

void loop() {
    static bool connected = false;
    const bool nowConnected = WiFi.status() == WL_CONNECTED;
    if (nowConnected != connected) {
        connected = nowConnected;
        digitalWrite(LED_PIN, connected ? HIGH : LOW);
        if (connected) logLine("Wi-Fi connected, IP %s", WiFi.localIP().toString().c_str());
        else logLine("Wi-Fi lost");
    }

    if (pressed()) {
        presses++;
        logLine("Pressed, count=%u", presses);
        xQueueOverwrite(reportQueue, &presses);
    }

    delay(1);
}
