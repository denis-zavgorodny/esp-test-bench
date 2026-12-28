// Copy to secrets.h for the real board (env esp32dev). secrets.h is not committed.
#pragma once

#define WIFI_SSID "your-network"
#define WIFI_PASSWORD "your-password"
#define MQTT_HOST "mqtt.example.com"
#define MQTT_USER "lamp"
#define MQTT_PASSWORD "your-mqtt-password"
// The root CA of your broker's certificate, PEM.
#define MQTT_ROOT_CA "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----\n"
