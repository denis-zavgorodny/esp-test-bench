"""Pictures of what a screen part shows: one bit a pixel, saved as PNG.

Only the standard library: a picture is written as a 1-bit greyscale PNG
(lit pixels white) and read back from one. Snapshots are compared pixel by
pixel, so a test can say "the screen shows this" with a file next to it.
"""

from __future__ import annotations

import struct
import zlib
from dataclasses import dataclass
from pathlib import Path

_SIGNATURE = b"\x89PNG\r\n\x1a\n"


@dataclass(frozen=True)
class Picture:
    """A monochrome picture: `width` x `height` pixels, rows top to bottom, a bit each, the leftmost the
    most significant bit of a row's first byte, 1 lit."""

    width: int
    height: int
    bits: bytes

    @property
    def row_bytes(self) -> int:
        return (self.width + 7) // 8

    def lit(self, x: int, y: int) -> bool:
        """Whether the pixel at column `x`, row `y` (from the top left) is lit."""
        return bool(self.bits[y * self.row_bytes + x // 8] >> (7 - x % 8) & 1)

    def count(self) -> int:
        """How many pixels are lit."""
        return sum(bin(byte).count("1") for byte in self.bits)

    def differences(self, other: Picture) -> int:
        """How many pixels differ from `other`, which has the same size."""
        return sum(bin(a ^ b).count("1") for a, b in zip(self.bits, other.bits))

    def text(self) -> str:
        """The picture as text, a character a pixel: `#` lit, `.` dark."""
        return "\n".join("".join("#" if self.lit(x, y) else "." for x in range(self.width))
                         for y in range(self.height))

    def save(self, path: str | Path) -> Path:
        """Write it as a PNG; returns the path."""
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        rows = b"".join(b"\x00" + self.bits[y * self.row_bytes:(y + 1) * self.row_bytes] for y in range(self.height))

        def chunk(kind: bytes, data: bytes) -> bytes:
            return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

        header = struct.pack(">IIBBBBB", self.width, self.height, 1, 0, 0, 0, 0)  # 1 bit, greyscale
        path.write_bytes(_SIGNATURE + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows))
                         + chunk(b"IEND", b""))
        return path

    @classmethod
    def load(cls, path: str | Path) -> Picture:
        """Read a PNG this module wrote: 1-bit greyscale, not interlaced."""
        data = Path(path).read_bytes()
        if not data.startswith(_SIGNATURE):
            raise ValueError(f"{path} is not a PNG")
        at, idat, header = len(_SIGNATURE), b"", None
        while at < len(data):
            (length,) = struct.unpack(">I", data[at:at + 4])
            kind, body = data[at + 4:at + 8], data[at + 8:at + 8 + length]
            at += 12 + length
            if kind == b"IHDR":
                header = struct.unpack(">IIBBBBB", body)
            elif kind == b"IDAT":
                idat += body
        if header is None or header[2:] != (1, 0, 0, 0, 0):
            raise ValueError(f"{path}: a snapshot is a 1-bit greyscale PNG as the bench writes it; "
                             f"delete it and run again to write it anew")
        width, height = header[0], header[1]
        row_bytes = (width + 7) // 8
        raw = zlib.decompress(idat)
        rows = []
        for y in range(height):
            line = raw[y * (row_bytes + 1):(y + 1) * (row_bytes + 1)]
            if line[0] != 0:
                raise ValueError(f"{path}: a PNG row filter the bench does not write")
            rows.append(line[1:])
        return cls(width, height, b"".join(rows))
