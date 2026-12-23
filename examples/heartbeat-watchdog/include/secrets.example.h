// Copy to secrets.h for the real board (env esp32dev). secrets.h is not committed.
#pragma once

#define WIFI_SSID "your-network"
#define WIFI_PASSWORD "your-password"
#define HEARTBEAT_URL "https://api.example.com/heartbeat"

// PEM of the root CA that signed the server's certificate.
static const char ROOT_CA[] = R"PEM(
-----BEGIN CERTIFICATE-----
...
-----END CERTIFICATE-----
)PEM";
