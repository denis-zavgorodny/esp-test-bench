# Spike experiments

Reproductions of esp-emu gaps the bench works around (found on 1.6.0,
still there on 1.7.0), kept for reports upstream. Some read files outside the repository. Run with
`node spike/<name>.ts`.

- `wifi-drop.ts`: the soft AP cannot be taken away and brought back, so
  the bench has no Wi-Fi drop.
- `refused.ts`, `refuse-variants.ts`, `refuse-other-ip.ts`: a connection
  to an address with no service behind it hangs instead of being refused.
