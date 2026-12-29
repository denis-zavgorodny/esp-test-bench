// etb-probe: reference firmware for the esp-test-bench engine conformance suite.
//
// Every line it prints starts with "ETB " so the suite can tell its output
// from the ROM and the framework. Commands arrive as lines on UART0:
//
//   echo <text>          ETB echo <text>
//   wifi <ssid> <pass>   joins the network; ETB wifi ip <a.b.c.d> gw <a.b.c.d>
//   tcp <ip> <port>      sends "hello\n", prints the first reply line:
//                        ETB tcp reply <line> | ETB tcp error <what>
//   udp <ip> <port>      sends "ping" from port 40000, prints the reply:
//                        ETB udp reply <text> from <ip>:<port> | ETB udp timeout
//   dns <host>           resolves a name with WiFi.hostByName():
//                        ETB dns <host> <a.b.c.d> | ETB dns <host> error
//                        (each line ends with " server <the DNS server's IP>")
//   time <server>        configTime() with that NTP server, then waits up to 20 s
//                        for the clock to be set:
//                        ETB time <unix seconds> after <ms> ms | ETB time timeout
//   select <ms>          select() on an idle UDP socket with a timeout:
//                        ETB select returned <n> after <ms> ms
//   adc <pin>            analogReadMilliVolts() on that pin: ETB adc <mV>
//   dht <pin>            reads a DHT22 on that pin, bit by bit with micros():
//                        ETB dht <°C> <%RH> | ETB dht error <stage>
//   sht31 <sda> <scl>    a single-shot measurement from an SHT31 at 0x44 over I2C:
//                        ETB sht31 <°C> <%RH> | ETB sht31 error <what>
//   restart              ESP.restart()
//   panic                abort(), a fault the engine should report
//
// Without commands it reports:
//   ETB boot reason <n>  once, after reset
//   ETB tick <millis>    every 1000 ms by millis()
//   ETB in <0|1>         when GPIO4 changes; GPIO2 follows GPIO4

#include <Arduino.h>
#include <WiFi.h>
#include <WiFiUdp.h>
#include <Wire.h>
#include <esp_system.h>
#include <time.h>
#include <lwip/sockets.h>

static const int IN_PIN = 4;
static const int OUT_PIN = 2;

static String line;
static unsigned long nextTick = 0;
static int lastIn = -1;

/** Microseconds the pin stayed at `level`, or -1 after `timeoutUs`. */
static long whileLevel(int pin, int level, unsigned long timeoutUs) {
    const unsigned long start = micros();
    while (digitalRead(pin) == level) {
        if (micros() - start > timeoutUs) return -1;
    }
    return static_cast<long>(micros() - start);
}

/** One DHT22 reading: 0, or the stage it failed at. */
static int readDht(int pin, float *celsius, float *humidity) {
    uint8_t data[5] = {0, 0, 0, 0, 0};
    pinMode(pin, OUTPUT);
    digitalWrite(pin, LOW);
    delay(2);  // the start pulse: at least 1 ms low
    pinMode(pin, INPUT_PULLUP);
    if (whileLevel(pin, HIGH, 200) < 0) return 1;  // the sensor answers within 20-40 us
    if (whileLevel(pin, LOW, 200) < 0) return 2;   // 80 us low
    if (whileLevel(pin, HIGH, 200) < 0) return 3;  // 80 us high
    for (int i = 0; i < 40; i++) {
        if (whileLevel(pin, LOW, 200) < 0) return 4;  // 50 us low before each bit
        const long high = whileLevel(pin, HIGH, 200);  // 26-28 us is a 0, 70 us a 1
        if (high < 0) return 5;
        data[i / 8] = static_cast<uint8_t>((data[i / 8] << 1) | (high > 45 ? 1 : 0));
    }
    if (static_cast<uint8_t>(data[0] + data[1] + data[2] + data[3]) != data[4]) return 6;
    *humidity = ((data[0] << 8) | data[1]) / 10.0f;
    *celsius = (((data[2] & 0x7f) << 8) | data[3]) / 10.0f * ((data[2] & 0x80) ? -1 : 1);
    return 0;
}

static void handle(const String &cmd) {
    if (cmd.startsWith("echo ")) {
        Serial.printf("ETB echo %s\n", cmd.substring(5).c_str());
    } else if (cmd.startsWith("wifi ")) {
        const int sp = cmd.indexOf(' ', 5);
        const String ssid = cmd.substring(5, sp);
        const String pass = sp > 0 ? cmd.substring(sp + 1) : "";
        WiFi.mode(WIFI_STA);
        WiFi.begin(ssid.c_str(), pass.c_str());
        const unsigned long start = millis();
        while (WiFi.status() != WL_CONNECTED && millis() - start < 20000) delay(50);
        if (WiFi.status() == WL_CONNECTED) {
            Serial.printf("ETB wifi ip %s gw %s\n", WiFi.localIP().toString().c_str(),
                          WiFi.gatewayIP().toString().c_str());
        } else {
            Serial.printf("ETB wifi error status %d\n", static_cast<int>(WiFi.status()));
        }
    } else if (cmd.startsWith("tcp ")) {
        const int sp = cmd.indexOf(' ', 4);
        IPAddress ip;
        ip.fromString(cmd.substring(4, sp));
        const int port = cmd.substring(sp + 1).toInt();
        WiFiClient client;
        if (!client.connect(ip, port, 5000)) {
            Serial.println("ETB tcp error connect");
            return;
        }
        client.print("hello\n");
        // Not readStringUntil(): it waits out its timeout after a reset, and
        // WiFiClient::setTimeout() takes seconds. This stops when the
        // connection is gone.
        String reply;
        bool line = false;
        const unsigned long start = millis();
        while (millis() - start < 5000) {
            if (client.available()) {
                const char c = client.read();
                if (c == '\n') { line = true; break; }
                reply += c;
            } else if (!client.connected()) {
                break;
            } else {
                delay(1);
            }
        }
        const bool reset = !line && !client.connected();
        client.stop();
        if (line) Serial.printf("ETB tcp reply %s\n", reply.c_str());
        else Serial.printf("ETB tcp error %s\n", reset ? "reset" : "timeout");
    } else if (cmd.startsWith("udp ")) {
        const int sp = cmd.indexOf(' ', 4);
        IPAddress ip;
        ip.fromString(cmd.substring(4, sp));
        const int port = cmd.substring(sp + 1).toInt();
        WiFiUDP udp;
        udp.begin(40000);
        udp.beginPacket(ip, port);
        udp.print("ping");
        udp.endPacket();
        const unsigned long start = millis();
        while (millis() - start < 3000) {
            const int size = udp.parsePacket();
            if (size > 0) {
                char buf[64] = {0};
                udp.read(buf, sizeof(buf) - 1);
                Serial.printf("ETB udp reply %s from %s:%u\n", buf,
                              udp.remoteIP().toString().c_str(), udp.remotePort());
                udp.stop();
                return;
            }
            delay(10);
        }
        udp.stop();
        Serial.println("ETB udp timeout");
    } else if (cmd.startsWith("dns ")) {
        const String host = cmd.substring(4);
        IPAddress ip;
        const String server = WiFi.dnsIP().toString();
        if (WiFi.hostByName(host.c_str(), ip) == 1) {
            Serial.printf("ETB dns %s %s server %s\n", host.c_str(), ip.toString().c_str(), server.c_str());
        } else {
            Serial.printf("ETB dns %s error server %s\n", host.c_str(), server.c_str());
        }
    } else if (cmd.startsWith("time ")) {
        static String server;  // configTime() keeps the pointer
        server = cmd.substring(5);
        const unsigned long start = millis();
        configTime(0, 0, server.c_str());
        while (time(nullptr) < 1000000000 && millis() - start < 20000) delay(10);
        const time_t now = time(nullptr);
        if (now >= 1000000000) {
            Serial.printf("ETB time %ld after %lu ms\n", static_cast<long>(now), millis() - start);
        } else {
            Serial.println("ETB time timeout");
        }
    } else if (cmd.startsWith("select ")) {
        const long timeoutMs = cmd.substring(7).toInt();
        const int fd = socket(AF_INET, SOCK_DGRAM, 0);
        fd_set readSet;
        FD_ZERO(&readSet);
        FD_SET(fd, &readSet);
        struct timeval tv = {timeoutMs / 1000, (timeoutMs % 1000) * 1000};
        const unsigned long start = millis();
        const int res = select(fd + 1, &readSet, nullptr, nullptr, &tv);
        Serial.printf("ETB select returned %d after %lu ms\n", res, millis() - start);
        close(fd);
    } else if (cmd.startsWith("adc ")) {
        Serial.printf("ETB adc %lu\n", static_cast<unsigned long>(analogReadMilliVolts(cmd.substring(4).toInt())));
    } else if (cmd.startsWith("dht ")) {
        float celsius = 0, humidity = 0;
        const int error = readDht(cmd.substring(4).toInt(), &celsius, &humidity);
        if (error) Serial.printf("ETB dht error %d\n", error);
        else Serial.printf("ETB dht %.1f %.1f\n", celsius, humidity);
    } else if (cmd.startsWith("sht31 ")) {
        const int space = cmd.indexOf(' ', 6);
        Wire.begin(cmd.substring(6, space).toInt(), cmd.substring(space + 1).toInt());
        Wire.beginTransmission(0x44);
        Wire.write(0x24);  // single shot, high repeatability, no clock stretching
        Wire.write(0x00);
        const int sent = Wire.endTransmission();
        delay(20);
        uint8_t raw[6];
        if (sent != 0) {
            Serial.printf("ETB sht31 error write %d\n", sent);
        } else if (Wire.requestFrom(0x44, 6) != 6) {
            Serial.println("ETB sht31 error read");
        } else {
            for (uint8_t &b : raw) b = Wire.read();
            const float celsius = -45 + 175 * ((raw[0] << 8) | raw[1]) / 65535.0f;
            const float humidity = 100 * ((raw[3] << 8) | raw[4]) / 65535.0f;
            Serial.printf("ETB sht31 %.1f %.1f\n", celsius, humidity);
        }
        Wire.end();
    } else if (cmd == "restart") {
        Serial.println("ETB restarting");
        Serial.flush();
        ESP.restart();
    } else if (cmd == "panic") {
        Serial.println("ETB panicking");
        Serial.flush();
        abort();
    } else {
        Serial.printf("ETB unknown %s\n", cmd.c_str());
    }
}

void setup() {
    Serial.begin(115200);
    pinMode(IN_PIN, INPUT_PULLDOWN);
    pinMode(OUT_PIN, OUTPUT);
    Serial.printf("ETB boot reason %d\n", static_cast<int>(esp_reset_reason()));
    nextTick = millis() + 1000;
}

void loop() {
    const int in = digitalRead(IN_PIN);
    if (in != lastIn) {
        lastIn = in;
        digitalWrite(OUT_PIN, in);
        Serial.printf("ETB in %d\n", in);
    }
    const unsigned long now = millis();
    if (static_cast<long>(now - nextTick) >= 0) {
        Serial.printf("ETB tick %lu\n", now);
        nextTick += 1000;
    }
    while (Serial.available()) {
        const char c = static_cast<char>(Serial.read());
        if (c == '\n') {
            line.trim();
            if (line.length()) handle(line);
            line = "";
        } else {
            line += c;
        }
    }
    delay(1);
}
