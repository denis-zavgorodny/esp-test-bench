// serial-cli: a command line on the serial port that drives an LED.
//
// Commands, one per line (115200 baud):
//   led on | led off       the LED on GPIO2
//   led blink <ms>         blink with that period, half on and half off; 100..5000
//   status                 prints "status led=<on|off|blink <ms>> uptime=<s>"
// Each command answers "ok" or "error: <why>". Lines longer than 63
// characters are refused whole.

#include <Arduino.h>

static const int LED_PIN = 2;
static const size_t MAX_LINE = 63;
static const long MIN_PERIOD_MS = 100;
static const long MAX_PERIOD_MS = 5000;

enum class Mode { Off, On, Blink };
static Mode mode = Mode::Off;
static long blinkPeriod = 0;
static unsigned long blinkStart = 0;

static void handle(const String &line) {
    if (line == "led on") {
        mode = Mode::On;
    } else if (line == "led off") {
        mode = Mode::Off;
    } else if (line.startsWith("led blink ")) {
        const String arg = line.substring(10);
        const long period = arg.toInt();
        if (period < MIN_PERIOD_MS || period > MAX_PERIOD_MS || String(period) != arg) {
            Serial.printf("error: period must be %ld..%ld ms\n", MIN_PERIOD_MS, MAX_PERIOD_MS);
            return;
        }
        mode = Mode::Blink;
        blinkPeriod = period;
        blinkStart = millis();
    } else if (line == "status") {
        const char *led = mode == Mode::On ? "on" : mode == Mode::Off ? "off" : "blink";
        if (mode == Mode::Blink) Serial.printf("status led=%s %ld uptime=%lu\n", led, blinkPeriod, millis() / 1000);
        else Serial.printf("status led=%s uptime=%lu\n", led, millis() / 1000);
        return;
    } else {
        Serial.printf("error: unknown command \"%s\"\n", line.c_str());
        return;
    }
    Serial.println("ok");
}

void setup() {
    Serial.begin(115200);
    pinMode(LED_PIN, OUTPUT);
    Serial.println("ready");
}

void loop() {
    static String line;
    static bool tooLong = false;
    while (Serial.available()) {
        const char c = Serial.read();
        if (c == '\r') continue;
        if (c != '\n') {
            if (line.length() < MAX_LINE) line += c;
            else tooLong = true;
            continue;
        }
        if (tooLong) Serial.println("error: line too long");
        else if (line.length()) handle(line);
        line = "";
        tooLong = false;
    }

    bool on = mode == Mode::On;
    if (mode == Mode::Blink) on = (millis() - blinkStart) % blinkPeriod < (unsigned long)blinkPeriod / 2;
    digitalWrite(LED_PIN, on ? HIGH : LOW);
    delay(1);
}
