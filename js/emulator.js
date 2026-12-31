// Thin wrapper around the compiled MissingNo core (missingno.wasm).

export const WIDTH = 160;
export const HEIGHT = 144;

export class Emulator {
  constructor(exports, memory) {
    this.exports = exports;
    this.memory = memory;
  }

  static async load(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
    const bytes = await response.arrayBuffer();
    const { instance } = await WebAssembly.instantiate(bytes, {});
    return new Emulator(instance.exports, instance.exports.memory);
  }

  u8() {
    return new Uint8Array(this.memory.buffer);
  }

  /** Copy a ROM into the staging buffer and return the core's header sizes. */
  stageRom(rom) {
    const mem = this.u8();
    const ptr = this.exports.mnw_rom_buffer();
    const capacity = this.exports.mnw_rom_capacity();
    mem.fill(0, ptr, ptr + capacity);
    mem.set(rom.subarray(0, Math.min(rom.length, capacity)), ptr);
    return {
      romSize: this.exports.mnw_rom_size(),
      ramSize: this.exports.mnw_ram_size(),
    };
  }

  init() {
    return this.exports.mnw_init() === 1;
  }

  verify() {
    return this.exports.mnw_verify();
  }

  title() {
    const ptr = this.exports.mnw_title();
    const mem = this.u8();
    let out = '';
    for (let i = 0; i < 16; i++) {
      const byte = mem[ptr + i];
      if (byte === 0) break;
      out += String.fromCharCode(byte);
    }
    return out;
  }

  runFrame(bits) {
    this.exports.mnw_run_frame(bits >>> 0);
  }

  /** View of the 160x144 raw shade framebuffer. Valid until the next frame. */
  framebuffer() {
    const ptr = this.exports.mnw_framebuffer();
    return this.u8().subarray(ptr, ptr + WIDTH * HEIGHT);
  }

  cartRamPtr() {
    return this.exports.mnw_cart_ram();
  }

  /** View of cartridge RAM. Valid until something changes linear memory. */
  cartRamView(length) {
    const ptr = this.cartRamPtr();
    return this.u8().subarray(ptr, ptr + length);
  }

  readCartRam(length) {
    return this.cartRamView(length).slice();
  }

  writeCartRam(data) {
    const ptr = this.cartRamPtr();
    const mem = this.u8();
    mem.fill(0, ptr, ptr + 0x20000);
    mem.set(data.subarray(0, Math.min(data.length, 0x20000)), ptr);
  }

  stateSize() {
    return this.exports.mnw_state_size();
  }

  saveState() {
    if (this.exports.mnw_state_save() !== 1) throw new Error('MissingNo could not serialize the state.');
    const ptr = this.exports.mnw_state_buffer();
    const size = this.stateSize();
    return this.u8().slice(ptr, ptr + size);
  }

  loadState(bytes) {
    const size = this.stateSize();
    if (!bytes || bytes.length !== size) return false;
    const ptr = this.exports.mnw_state_buffer();
    this.u8().set(bytes, ptr);
    return this.exports.mnw_state_load(size) === 1;
  }
}
