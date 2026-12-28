# Spike experiments

Reproductions of esp-emu 1.6.0 gaps the bench works around, kept for
reports upstream. Some read files outside the repository. Run with
`node spike/<name>.ts`.

- `wifi-drop.ts`: the soft AP cannot be taken away and brought back, so
  the bench has no Wi-Fi drop.
- `refused.ts`, `refuse-variants.ts`, `refuse-other-ip.ts`: a connection
  to an address with no service behind it hangs instead of being refused.
