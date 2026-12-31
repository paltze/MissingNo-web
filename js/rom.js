// Cartridge header inspection and validation.

export const MAX_ROM_BYTES = 0x200000;
export const MAX_FILE_BYTES = 8 << 20;
const HEADER_END = 0x150;

const NINTENDO_LOGO = [
  0xce, 0xed, 0x66, 0x66, 0xcc, 0x0d, 0x00, 0x0b, 0x03, 0x73, 0x00, 0x83,
  0x00, 0x0c, 0x00, 0x0d, 0x00, 0x08, 0x11, 0x1f, 0x88, 0x89, 0x00, 0x0e,
  0xdc, 0xcc, 0x6e, 0xe6, 0xdd, 0xdd, 0xd9, 0x99, 0xbb, 0xbb, 0x67, 0x63,
  0x6e, 0x0e, 0xec, 0xcc, 0xdd, 0xdc, 0x99, 0x9f, 0xbb, 0xb9, 0x33, 0x3e,
];

const ROM_SIZES = {
  0x00: 32 * 1024,
  0x01: 64 * 1024,
  0x02: 128 * 1024,
  0x03: 256 * 1024,
  0x04: 512 * 1024,
  0x05: 1024 * 1024,
  0x06: 2 * 1024 * 1024,
  0x07: 4 * 1024 * 1024,
  0x08: 8 * 1024 * 1024,
  0x52: (9 * 1024 * 1024) / 8,
  0x53: (10 * 1024 * 1024) / 8,
  0x54: (12 * 1024 * 1024) / 8,
};

const RAM_SIZES = {
  0x00: 0,
  0x01: 2 * 1024,
  0x02: 8 * 1024,
  0x03: 32 * 1024,
  0x04: 128 * 1024,
  0x05: 64 * 1024,
};

const MAPPER_NAMES = {
  0x00: 'ROM only',
  0x01: 'MBC1',
  0x02: 'MBC1 + RAM',
  0x03: 'MBC1 + RAM + battery',
  0x05: 'MBC2',
  0x06: 'MBC2 + battery',
  0x08: 'ROM + RAM',
  0x09: 'ROM + RAM + battery',
  0x0f: 'MBC3 + timer + battery',
  0x10: 'MBC3 + timer + RAM + battery',
  0x11: 'MBC3',
  0x12: 'MBC3 + RAM',
  0x13: 'MBC3 + RAM + battery',
  0x19: 'MBC5',
  0x1a: 'MBC5 + RAM',
  0x1b: 'MBC5 + RAM + battery',
  0x1c: 'MBC5 + rumble',
  0x1d: 'MBC5 + rumble + RAM',
  0x1e: 'MBC5 + rumble + RAM + battery',
};

const BATTERY_MAPPERS = new Set([0x03, 0x06, 0x09, 0x0f, 0x10, 0x13, 0x1b, 0x1e]);

const UNSUPPORTED = {
  0x0b: 'MMM01',
  0x0c: 'MMM01',
  0x0d: 'MMM01',
  0x20: 'MBC6',
  0x22: 'MBC7',
  0xfc: 'Game Boy Camera',
  0xfd: 'TAMA5',
  0xfe: 'HuC3',
  0xff: 'HuC1',
};

export function formatBytes(size) {
  if (size >= 1024 * 1024 && size % (1024 * 1024) === 0) return `${size / (1024 * 1024)} MB`;
  if (size >= 1024 && size % 1024 === 0) return `${size / 1024} KB`;
  return `${size} bytes`;
}

function decodeTitle(bytes) {
  let out = '';
  for (let i = 0; i < 15; i++) {
    const byte = bytes[0x134 + i];
    if (byte === 0 || byte === 0x80 || byte < 0x20 || byte > 0x7e) break;
    out += String.fromCharCode(byte);
  }
  return out.trim();
}

export function nameFromFile(filename) {
  const base = filename.replace(/^.*[\\/]/, '');
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return stem.trim() || 'Game';
}

export function readHeader(rom) {
  if (!rom || rom.length < HEADER_END) {
    throw new Error('This file is too small to be a Game Boy ROM.');
  }
  if (rom.length > MAX_FILE_BYTES) {
    throw new Error('This file is too big to be a Game Boy ROM.');
  }

  const mapper = rom[0x147];
  if (UNSUPPORTED[mapper]) {
    throw new Error(`${UNSUPPORTED[mapper]} cartridges are not supported yet.`);
  }
  const supported =
    mapper <= 0x03 ||
    mapper === 0x05 ||
    mapper === 0x06 ||
    mapper === 0x08 ||
    mapper === 0x09 ||
    (mapper >= 0x0f && mapper <= 0x13) ||
    (mapper >= 0x19 && mapper <= 0x1e);
  if (!supported) {
    throw new Error('This does not look like a Game Boy ROM.');
  }

  const romLen = ROM_SIZES[rom[0x148]] ?? 0;
  if (romLen === 0) throw new Error("This ROM's header has an unknown size.");
  if (romLen > MAX_ROM_BYTES) {
    throw new Error(
      `This is a ${romLen >> 20} MB ROM. MissingNo supports up to ${MAX_ROM_BYTES >> 20} MB for now.`
    );
  }
  if (romLen > rom.length) {
    throw new Error(
      `This ROM is incomplete: ${Math.trunc(rom.length / 1024)} KB of ${Math.trunc(romLen / 1024)} KB.`
    );
  }

  const isMbc2 = mapper === 0x05 || mapper === 0x06;
  const ramLen = isMbc2 ? 512 : RAM_SIZES[rom[0x149]] ?? 0;
  const battery = BATTERY_MAPPERS.has(mapper) && ramLen > 0;

  return {
    mapper,
    mapperName: MAPPER_NAMES[mapper] ?? 'Unknown mapper',
    romLen,
    ramLen,
    battery,
    colorOnly: rom[0x143] === 0xc0,
    title: decodeTitle(rom),
  };
}

/** Returns 0 (valid), 1 (logo), 2 (header checksum) or 3 (global checksum). */
export function verifyRom(rom, romLen) {
  for (let i = 0; i < NINTENDO_LOGO.length; i++) {
    if (rom[0x104 + i] !== NINTENDO_LOGO[i]) return 1;
  }
  let header = 0;
  for (let i = 0x134; i <= 0x14c; i++) header = (header - rom[i] - 1) & 0xff;
  if (header !== rom[0x14d]) return 2;

  let sum = 0;
  for (let i = 0; i < romLen; i++) {
    if (i !== 0x14e && i !== 0x14f) sum = (sum + rom[i]) & 0xffff;
  }
  const stored = (rom[0x14e] << 8) | rom[0x14f];
  return sum === stored ? 0 : 3;
}

export function verificationLabel(status) {
  switch (status) {
    case 0:
      return 'OK: Logo and checksums valid';
    case 1:
      return 'WARN: Nintendo logo differs';
    case 2:
      return 'WARN: Header checksum mismatch';
    case 3:
      return 'WARN: Global checksum mismatch';
    default:
      return '—';
  }
}

let crcTable = null;

export function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}
