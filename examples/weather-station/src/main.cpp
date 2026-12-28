// weather-station: a DHT22 on GPIO4, an SSD1306 OLED on I2C (SDA 21, SCL 22)
// and a knob (a potentiometer on GPIO34) that sets an alarm temperature.
//
// Every 2 s the board reads the sensor and shows the temperature, the
// humidity and the alarm temperature on the screen. The knob sets the alarm,
// 0 °C turned fully left and 1 °C more for every 82.5 mV on the pad; the
// ESP32's ADC reads at most about 3.1 V, so fully right is 38 °C. The LED on
// GPIO2 is on while it is warmer than that. A reading that fails is shown as
// "no sensor" and leaves the LED as it was.

#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <Arduino.h>
#include <DHT.h>
#include <Wire.h>

static const int DHT_PIN = 4;
static const int KNOB_PIN = 34;
static const int LED_PIN = 2;
static const unsigned long READ_EVERY_MS = 2000;
static const float ALARM_MAX_C = 40;

static DHT dht(DHT_PIN, DHT22);
static Adafruit_SSD1306 screen(128, 64, &Wire, -1);
static unsigned long nextRead = 0;

/** The alarm temperature the knob is set to, in whole °C. */
static int alarmCelsius() {
    return static_cast<int>(analogReadMilliVolts(KNOB_PIN) * ALARM_MAX_C / 3300 + 0.5f);
}

static void show(float celsius, float humidity, int alarm) {
    screen.clearDisplay();
    screen.setTextColor(SSD1306_WHITE);
    screen.setCursor(0, 0);
    if (isnan(celsius)) {
        screen.setTextSize(2);
        screen.print("no sensor");
    } else {
        screen.setTextSize(3);
        screen.printf("%.1fC", celsius);
        screen.setTextSize(2);
        screen.setCursor(0, 30);
        screen.printf("%.0f%%", humidity);
    }
    screen.setTextSize(1);
    screen.setCursor(0, 54);
    screen.printf("alarm above %dC", alarm);
    screen.display();
}

void setup() {
    Serial.begin(115200);
    pinMode(LED_PIN, OUTPUT);
    digitalWrite(LED_PIN, LOW);
    dht.begin();
    Wire.begin(21, 22);
    if (!screen.begin(SSD1306_SWITCHCAPVCC, 0x3C)) Serial.println("no screen");
    Serial.println("weather station started");
}

void loop() {
    if (static_cast<long>(millis() - nextRead) < 0) {
        delay(10);
        return;
    }
    nextRead = millis() + READ_EVERY_MS;
    const float celsius = dht.readTemperature();
    const float humidity = dht.readHumidity();
    const int alarm = alarmCelsius();
    show(celsius, humidity, alarm);
    if (isnan(celsius)) {
        Serial.printf("no sensor, alarm above %d C\n", alarm);
        return;
    }
    const bool hot = celsius > alarm;
    digitalWrite(LED_PIN, hot ? HIGH : LOW);
    Serial.printf("%.1f C %.0f %%, alarm above %d C%s\n", celsius, humidity, alarm, hot ? ", ALARM" : "");
}
