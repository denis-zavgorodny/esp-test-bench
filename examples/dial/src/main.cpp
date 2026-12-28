// dial: a KY-040 rotary encoder (CLK GPIO25, DT GPIO26, switch GPIO27) sets
// the angle of an SG90 servo on GPIO13, 10° a detent from 0° to 180°, and a
// strip of 8 WS2812 LEDs on GPIO14 shows it as a bar: one LED more for every
// 22.5°, green, and all red at 180°. Pushing the knob sends the servo back to
// 0°. The PCNT counts the encoder, so no edge is lost while the loop sleeps.

#include <Adafruit_NeoPixel.h>
#include <Arduino.h>
#include <ESP32Encoder.h>
#include <ESP32Servo.h>

static const int CLK_PIN = 25;
static const int DT_PIN = 26;
static const int SWITCH_PIN = 27;
static const int SERVO_PIN = 13;
static const int STRIP_PIN = 14;
static const int LEDS = 8;
static const int DEGREES_A_DETENT = 10;
static const int MAX_ANGLE = 180;

static ESP32Encoder encoder;
static Servo servo;
static Adafruit_NeoPixel strip(LEDS, STRIP_PIN, NEO_GRB + NEO_KHZ800);
static int angle = -1;
static bool wasPressed = false;

static void show(int newAngle) {
    angle = newAngle;
    servo.write(angle);
    const int lit = (angle * LEDS + MAX_ANGLE / 2) / MAX_ANGLE;  // rounded
    const uint32_t colour = angle == MAX_ANGLE ? strip.Color(255, 0, 0) : strip.Color(0, 64, 0);
    for (int i = 0; i < LEDS; i++) strip.setPixelColor(i, i < lit ? colour : 0);
    strip.show();
    Serial.printf("angle %d\n", angle);
}

void setup() {
    Serial.begin(115200);
    pinMode(SWITCH_PIN, INPUT_PULLUP);
    ESP32Encoder::useInternalWeakPullResistors = puType::up;
    encoder.attachFullQuad(DT_PIN, CLK_PIN);  // 4 counts a detent, clockwise counting up
    encoder.clearCount();
    servo.setPeriodHertz(50);
    servo.attach(SERVO_PIN, 1000, 2000);  // the SG90's 0° and 180°
    // ESP32Servo's 10-bit timer has 19.5 µs steps: 90° would be a 1484 µs
    // pulse, 87°. 16 bits make it 1500 µs. After attach(), which sets 10.
    servo.setTimerWidth(16);
    strip.begin();
    show(0);
    Serial.println("dial started");
}

void loop() {
    const bool pressed = digitalRead(SWITCH_PIN) == LOW;
    if (pressed && !wasPressed) {
        encoder.clearCount();
        Serial.println("reset");
    }
    wasPressed = pressed;

    long detents = encoder.getCount() / 4;
    if (detents < 0 || detents * DEGREES_A_DETENT > MAX_ANGLE) {  // stop at the ends
        detents = detents < 0 ? 0 : MAX_ANGLE / DEGREES_A_DETENT;
        encoder.setCount(detents * 4);
    }
    const int wanted = static_cast<int>(detents) * DEGREES_A_DETENT;
    if (wanted != angle) show(wanted);
    delay(5);
}
