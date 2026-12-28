// mqtt-lamp: a lamp on GPIO2 that a home server drives over MQTT.
//
// Topics (all under home/lamp/):
//   set     the board subscribes: "on" or "off" switches the lamp
//   state   the board publishes "on" or "off" (retained) after every
//           change, whether a command or the button made it
//   status  "online" (retained) once connected; the broker publishes the
//           board's will, "offline" (retained), if the board disappears
//
// The button on GPIO4 (to GND) toggles the lamp. The board talks to the
// broker over TLS on port 8883 with a login, keeps the connection alive with
// a ping every 15 s, and reconnects after 1, 2, 4 ... 30 s when it is lost.

#include <Arduino.h>
#include <PubSubClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>

#ifdef BENCH_BUILD
#include <esp_test_bench.h>
#define WIFI_SSID ETB_WIFI_SSID
#define WIFI_PASSWORD ETB_WIFI_PASSWORD
#define MQTT_HOST "mqtt.example.com"
#define MQTT_USER "lamp"
#define MQTT_PASSWORD "bench-password"
#define MQTT_ROOT_CA ETB_CA_PEM
#else
#include "secrets.h"
#endif

static const int LAMP_PIN = 2;
static const int BUTTON_PIN = 4;
static const char *const CLIENT_ID = "mqtt-lamp";
static const char *const TOPIC_SET = "home/lamp/set";
static const char *const TOPIC_STATE = "home/lamp/state";
static const char *const TOPIC_STATUS = "home/lamp/status";
static const uint16_t KEEPALIVE_S = 15;
static const unsigned long RETRY_MIN_MS = 1000;
static const unsigned long RETRY_MAX_MS = 30000;
static const unsigned long DEBOUNCE_MS = 50;

static WiFiClientSecure net;
static PubSubClient mqtt(net);
static bool lampOn = false;
static bool stateToSend = true;  // the broker learns the state after each connect
static unsigned long retryMs = RETRY_MIN_MS;
static unsigned long nextAttempt = 0;

static void logLine(const char *format, ...) {
    char text[160];
    va_list args;
    va_start(args, format);
    vsnprintf(text, sizeof(text), format, args);
    va_end(args);
    Serial.printf("[%8lu] %s\n", millis(), text);
}

static void setLamp(bool on, const char *why) {
    if (on != lampOn) logLine("lamp %s (%s)", on ? "on" : "off", why);
    lampOn = on;
    digitalWrite(LAMP_PIN, on ? HIGH : LOW);
    stateToSend = true;
}

static void onMessage(char *topic, byte *payload, unsigned int length) {
    char text[16];
    const unsigned int n = length < sizeof(text) - 1 ? length : sizeof(text) - 1;
    memcpy(text, payload, n);
    text[n] = '\0';
    if (strcmp(topic, TOPIC_SET) != 0) return;
    if (strcmp(text, "on") == 0) setLamp(true, "command");
    else if (strcmp(text, "off") == 0) setLamp(false, "command");
    else logLine("ignored command \"%s\"", text);
}

static void connectMqtt() {
    logLine("MQTT connecting to %s", MQTT_HOST);
    // Will: QoS 1, retained, so a server that subscribes later still sees it.
    if (!mqtt.connect(CLIENT_ID, MQTT_USER, MQTT_PASSWORD, TOPIC_STATUS, 1, true, "offline")) {
        logLine("MQTT connect failed, state %d, next try in %lu ms", mqtt.state(), retryMs);
        nextAttempt = millis() + retryMs;
        retryMs = retryMs * 2 > RETRY_MAX_MS ? RETRY_MAX_MS : retryMs * 2;
        return;
    }
    retryMs = RETRY_MIN_MS;
    logLine("MQTT connected");
    mqtt.publish(TOPIC_STATUS, "online", true);
    mqtt.subscribe(TOPIC_SET, 1);
    stateToSend = true;
}

// --- button: a press counts once the level has been stable for DEBOUNCE_MS

static bool pressed() {
    static bool stable = false, last = false;
    static unsigned long changed = 0;
    const bool level = digitalRead(BUTTON_PIN) == LOW;
    const unsigned long now = millis();
    if (level != last) {
        last = level;
        changed = now;
    }
    if (level != stable && now - changed >= DEBOUNCE_MS) {
        stable = level;
        return level;
    }
    return false;
}

void setup() {
    Serial.begin(115200);
    pinMode(LAMP_PIN, OUTPUT);
    digitalWrite(LAMP_PIN, LOW);
    pinMode(BUTTON_PIN, INPUT_PULLUP);
    logLine("Started");

    WiFi.mode(WIFI_STA);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    while (WiFi.status() != WL_CONNECTED) delay(100);
    logLine("Wi-Fi connected");

    net.setCACert(MQTT_ROOT_CA);
    mqtt.setServer(MQTT_HOST, 8883);
    mqtt.setKeepAlive(KEEPALIVE_S);
    mqtt.setCallback(onMessage);
}

void loop() {
    if (pressed()) setLamp(!lampOn, "button");

    if (!mqtt.connected()) {
        static bool wasConnected = false;
        if (wasConnected) {
            wasConnected = false;
            logLine("MQTT lost, state %d", mqtt.state());
            nextAttempt = millis() + retryMs;
        }
        if ((long)(millis() - nextAttempt) >= 0) {
            connectMqtt();
            wasConnected = mqtt.connected();
        }
    } else {
        mqtt.loop();
        if (stateToSend && mqtt.publish(TOPIC_STATE, lampOn ? "on" : "off", true)) stateToSend = false;
    }
    delay(1);
}
