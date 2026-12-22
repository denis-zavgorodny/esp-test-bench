// blink: the smallest esp-test-bench example.
//
// The LED on GPIO2 is on for 100 ms once a second. Each press of the button
// on GPIO4 switches between that slow blink and a fast one (on for 100 ms
// every 250 ms) and prints the new mode.
//
// Wiring: the button connects GPIO4 to GND (the internal pull-up holds it
// high when released); the LED (with its resistor) goes from GPIO2 to GND.

#include <Arduino.h>

static const int LED_PIN = 2;
static const int BUTTON_PIN = 4;
static const unsigned long ON_MS = 100;
static const unsigned long SLOW_MS = 1000;
static const unsigned long FAST_MS = 250;
static const unsigned long DEBOUNCE_MS = 30;

/** True once per press, when the button has been down for DEBOUNCE_MS. */
static bool pressed() {
    static bool stable = false, last = false;
    static unsigned long changed = 0;
    const bool down = digitalRead(BUTTON_PIN) == LOW;
    const unsigned long now = millis();
    if (down != last) {
        last = down;
        changed = now;
    }
    if (down != stable && now - changed >= DEBOUNCE_MS) {
        stable = down;
        return down;
    }
    return false;
}

static unsigned long period = SLOW_MS;
static unsigned long cycleStart = 0;

void setup() {
    Serial.begin(115200);
    pinMode(LED_PIN, OUTPUT);
    pinMode(BUTTON_PIN, INPUT_PULLUP);
    Serial.println("blink: slow");
    cycleStart = millis();
}

void loop() {
    const unsigned long now = millis();
    if (pressed()) {
        period = period == SLOW_MS ? FAST_MS : SLOW_MS;
        cycleStart = now;
        Serial.printf("blink: %s\n", period == SLOW_MS ? "slow" : "fast");
    }
    if (now - cycleStart >= period) cycleStart += (now - cycleStart) / period * period;
    digitalWrite(LED_PIN, now - cycleStart < ON_MS ? HIGH : LOW);
    delay(1);
}
