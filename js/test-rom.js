// Builds a small, original 32 KiB Game Boy test cartridge in memory.
// It draws a tiled pattern and scrolls it with the D-pad.

const NINTENDO_LOGO = [
  0xce, 0xed, 0x66, 0x66, 0xcc, 0x0d, 0x00, 0x0b, 0x03, 0x73, 0x00, 0x83,
  0x00, 0x0c, 0x00, 0x0d, 0x00, 0x08, 0x11, 0x1f, 0x88, 0x89, 0x00, 0x0e,
  0xdc, 0xcc, 0x6e, 0xe6, 0xdd, 0xdd, 0xd9, 0x99, 0xbb, 0xbb, 0x67, 0x63,
  0x6e, 0x0e, 0xec, 0xcc, 0xdd, 0xdc, 0x99, 0x9f, 0xbb, 0xb9, 0x33, 0x3e,
];

// Tiny assembler: code is a list of bytes, label references, or fixups.
function assemble(origin, emit) {
  const bytes = [];
  const labels = new Map();
  const fixups = [];
  const api = {
    at: () => origin + bytes.length,
    label(name) {
      labels.set(name, origin + bytes.length);
    },
    bytes(...values) {
      for (const value of values.flat()) {
        if (typeof value === 'string') {
          fixups.push({ kind: 'abs', offset: bytes.length, label: value });
          bytes.push(0, 0);
        } else if (value && typeof value === 'object' && 'rel' in value) {
          fixups.push({ kind: 'rel', offset: bytes.length, label: value.rel });
          bytes.push(0);
        } else {
          bytes.push(value & 0xff);
        }
      }
    },
  };
  emit(api);
  for (const fixup of fixups) {
    const target = labels.get(fixup.label);
    if (target === undefined) throw new Error(`unknown label ${fixup.label}`);
    if (fixup.kind === 'abs') {
      bytes[fixup.offset] = target & 0xff;
      bytes[fixup.offset + 1] = (target >> 8) & 0xff;
    } else {
      const next = origin + fixup.offset + 1;
      const delta = target - next;
      if (delta < -128 || delta > 127) throw new Error(`branch out of range: ${fixup.label}`);
      bytes[fixup.offset] = delta & 0xff;
    }
  }
  return bytes;
}

function makeTileData() {
  const solid = (low, high) => Array.from({ length: 8 }, () => [low, high]).flat();
  const rotate = (value, shift) => ((value << shift) | (value >> (8 - shift))) & 0xff;

  const tiles = [];
  tiles.push(new Uint8Array(16)); // tile 0: blank
  tiles.push(new Uint8Array(solid(0xff, 0x00))); // tile 1: shade 1

  // Tile 2: checkerboard of shade 2 and shade 0.
  const checker = [];
  for (let row = 0; row < 8; row++) checker.push(0x00, row % 2 ? 0x55 : 0xaa);
  tiles.push(new Uint8Array(checker));

  // Tile 3: diagonal stripe of shade 3 over shade 1.
  const diagonal = [];
  for (let row = 0; row < 8; row++) diagonal.push(0xff, rotate(0x80, row));
  tiles.push(new Uint8Array(diagonal));

  // Tile 4: framed square.
  const frame = [];
  for (let row = 0; row < 8; row++) {
    const edge = row === 0 || row === 7 ? 0xff : 0x81;
    frame.push(edge, edge);
  }
  tiles.push(new Uint8Array(frame));
  return new Uint8Array(tiles.flatMap((tile) => Array.from(tile)));
}

export function makeTestRom() {
  const rom = new Uint8Array(0x8000);
  rom.set([0x00, 0xc3, 0x50, 0x01], 0x100); // nop; jp $0150
  rom.set(NINTENDO_LOGO, 0x104);
  const title = 'MISSINGNO TEST';
  for (let i = 0; i < 15; i++) rom[0x134 + i] = i < title.length ? title.charCodeAt(i) : 0;
  rom[0x147] = 0x00; // ROM only
  rom[0x148] = 0x00; // 32 KiB
  rom[0x149] = 0x00; // no cartridge RAM

  const tiles = makeTileData();
  const tileAddr = 0x0200;
  rom.set(tiles, tileAddr);

  const code = assemble(0x0150, (a) => {
    // Turn the LCD off while VRAM is filled.
    a.bytes(0xf3); // di
    a.bytes(0xaf, 0xe0, 0x40); // xor a; ldh ($40), a

    // Copy tile data into VRAM at $8000.
    a.bytes(0x21, tileAddr & 0xff, tileAddr >> 8); // ld hl, tileAddr
    a.bytes(0x11, 0x00, 0x80); // ld de, $8000
    a.bytes(0x01, tiles.length & 0xff, tiles.length >> 8); // ld bc, length
    a.label('copy_tiles');
    a.bytes(0x2a, 0x12, 0x13, 0x0b, 0x78, 0xb1, 0x20, { rel: 'copy_tiles' });

    // Fill the 32x32 background map with tiles 1..4.
    a.bytes(0x21, 0x00, 0x98); // ld hl, $9800
    a.bytes(0x16, 0x00); // ld d, 0
    a.label('row');
    a.bytes(0x1e, 0x00); // ld e, 0
    a.label('col');
    a.bytes(0x7a, 0x83, 0xe6, 0x03, 0x3c, 0x22); // ld a,d; add a,e; and 3; inc a; ld (hl+),a
    a.bytes(0x1c, 0x7b, 0xfe, 0x20, 0x20, { rel: 'col' }); // inc e; ld a,e; cp 32; jr nz, col
    a.bytes(0x14, 0x7a, 0xfe, 0x20, 0x20, { rel: 'row' }); // inc d; ld a,d; cp 32; jr nz, row

    // Normal palette, scroll origin at zero.
    a.bytes(0x3e, 0xe4, 0xe0, 0x47); // ld a,$E4; ldh ($47),a
    a.bytes(0xaf, 0xe0, 0x80, 0xe0, 0x81); // xor a; ldh ($80),a; ldh ($81),a
    a.bytes(0xe0, 0x42, 0xe0, 0x43); // ldh ($42),a; ldh ($43),a
    a.bytes(0x3e, 0x91, 0xe0, 0x40); // ld a,$91; ldh ($40),a

    // Once per frame: read the D-pad, nudge the scroll and draw.
    a.label('main');
    a.label('wait_vblank');
    a.bytes(0xf0, 0x44, 0xfe, 0x90, 0x20, { rel: 'wait_vblank' });
    a.label('leave_vblank');
    a.bytes(0xf0, 0x44, 0xfe, 0x90, 0x28, { rel: 'leave_vblank' });

    a.bytes(0x3e, 0x20, 0xe0, 0x00); // select direction keys
    a.bytes(0xf0, 0x00, 0x2f, 0xe6, 0x0f, 0x47); // read, invert, mask, -> B

    a.bytes(0xf0, 0x80, 0x3c); // A = scroll x; inc a (slow auto-scroll)
    a.bytes(0xcb, 0x40, 0x28, { rel: 'no_right' }); // bit 0,b; jr z
    a.bytes(0x3c); // inc a
    a.label('no_right');
    a.bytes(0xcb, 0x48, 0x28, { rel: 'no_left' }); // bit 1,b; jr z
    a.bytes(0x3d); // dec a
    a.label('no_left');
    a.bytes(0xe0, 0x80, 0xe0, 0x43); // store scroll x; SCX = a

    a.bytes(0xf0, 0x81); // A = scroll y
    a.bytes(0xcb, 0x50, 0x28, { rel: 'no_up' }); // bit 2,b; jr z
    a.bytes(0x3d); // dec a
    a.label('no_up');
    a.bytes(0xcb, 0x58, 0x28, { rel: 'no_down' }); // bit 3,b; jr z
    a.bytes(0x3c); // inc a
    a.label('no_down');
    a.bytes(0xe0, 0x81, 0xe0, 0x42); // store scroll y; SCY = a
    a.bytes(0x18, { rel: 'main' });
  });

  rom.set(code, 0x150);

  // Header checksum.
  let header = 0;
  for (let i = 0x134; i <= 0x14c; i++) header = (header - rom[i] - 1) & 0xff;
  rom[0x14d] = header;

  // Global checksum (the two checksum bytes are treated as zero).
  let global = 0;
  for (let i = 0; i < rom.length; i++) {
    if (i !== 0x14e && i !== 0x14f) global = (global + rom[i]) & 0xffff;
  }
  rom[0x14e] = global >> 8;
  rom[0x14f] = global & 0xff;

  return rom;
}
