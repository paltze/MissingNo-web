/*
 * WebAssembly boundary for the MissingNo core.
 *
 * The browser writes a ROM into `mnw_rom_buffer()`, calls `mnw_init()`, and then
 * drives the machine with `mnw_run_frame()`. Framebuffer, cartridge RAM and
 * save-state buffers are exposed as pointers into the same linear memory and
 * are read or copied by the frontend.
 */

#include <MissingNo/MissingNo.h>

#define MN_MAX_ROM 0x200000u
#define MN_STATE_BUF 0x30000u
#define MN_CORE_AREA 0x800000u

static unsigned char rom_buffer[MN_MAX_ROM];
static unsigned char state_buffer[MN_STATE_BUF];

/* The desktop frontend gives the core an 8 MiB zeroed area so a cartridge
 * selecting a bank past the end of its ROM still lands in valid memory. */
static _Alignas(16) unsigned char core_storage[MN_CORE_AREA];

static MissingNoCore* mn_core(void) {
    return (MissingNoCore*)core_storage;
}

/* Minimal freestanding helpers; the library itself never calls libc. */
void* memset(void* dst, int value, unsigned long long count) {
    unsigned char* out = (unsigned char*)dst;
    for (unsigned long long i = 0; i < count; i++)
        out[i] = (unsigned char)value;
    return dst;
}

void* memcpy(void* dst, const void* src, unsigned long long count) {
    unsigned char* out = (unsigned char*)dst;
    const unsigned char* in = (const unsigned char*)src;
    for (unsigned long long i = 0; i < count; i++)
        out[i] = in[i];
    return dst;
}

void* memmove(void* dst, const void* src, unsigned long long count) {
    unsigned char* out = (unsigned char*)dst;
    const unsigned char* in = (const unsigned char*)src;
    if (out < in) {
        for (unsigned long long i = 0; i < count; i++)
            out[i] = in[i];
    } else if (out > in) {
        for (unsigned long long i = count; i > 0; i--)
            out[i - 1] = in[i - 1];
    }
    return dst;
}

/* ROM staging buffer ----------------------------------------------------- */

unsigned int mnw_rom_capacity(void) {
    return MN_MAX_ROM;
}

unsigned int mnw_rom_buffer(void) {
    return (unsigned int)(unsigned long)rom_buffer;
}

unsigned int mnw_rom_size(void) {
    return (unsigned int)missingno_cartROM_size(rom_buffer);
}

unsigned int mnw_ram_size(void) {
    return (unsigned int)missingno_cartRAM_size(rom_buffer);
}

/* Core lifetime ---------------------------------------------------------- */

unsigned int mnw_core_size(void) {
    return (unsigned int)missingno_core_size();
}

int mnw_init(void) {
    return missingno_init(mn_core(), rom_buffer) ? 1 : 0;
}

int mnw_verify(void) {
    return (int)missingno_verify(mn_core());
}

unsigned int mnw_title(void) {
    static char title[16];
    missingno_game_title(mn_core(), title);
    return (unsigned int)(unsigned long)title;
}

/* Video, memory and input ------------------------------------------------ */

unsigned int mnw_framebuffer(void) {
    return (unsigned int)(unsigned long)missingno_framebuffer(mn_core());
}

unsigned int mnw_cart_ram(void) {
    return (unsigned int)(unsigned long)missingno_cartRAM(mn_core());
}

static void mn_fill_inputs(MissingNoInputs* in, unsigned int bits) {
    in->DPadR = (bits & (1u << 0)) ? MN_TRUE : MN_FALSE;
    in->DPadL = (bits & (1u << 1)) ? MN_TRUE : MN_FALSE;
    in->DPadU = (bits & (1u << 2)) ? MN_TRUE : MN_FALSE;
    in->DPadD = (bits & (1u << 3)) ? MN_TRUE : MN_FALSE;
    in->A = (bits & (1u << 4)) ? MN_TRUE : MN_FALSE;
    in->B = (bits & (1u << 5)) ? MN_TRUE : MN_FALSE;
    in->Select = (bits & (1u << 6)) ? MN_TRUE : MN_FALSE;
    in->Start = (bits & (1u << 7)) ? MN_TRUE : MN_FALSE;
}

void mnw_tick(unsigned int bits) {
    MissingNoInputs in;
    mn_fill_inputs(&in, bits);
    missingno_tick(mn_core(), &in);
}

/* 154 scanlines x 456 cycles is one DMG frame (70224 ticks). */
void mnw_run_frame(unsigned int bits) {
    MissingNoInputs in;
    mn_fill_inputs(&in, bits);
    for (unsigned int i = 0; i < 154u * 456u; i++)
        missingno_tick(mn_core(), &in);
}

/* Save states ------------------------------------------------------------ */

unsigned int mnw_state_size(void) {
    return (unsigned int)missingno_state_size();
}

unsigned int mnw_state_buffer(void) {
    return (unsigned int)(unsigned long)state_buffer;
}

int mnw_state_save(void) {
    return missingno_state_serialize(mn_core(), state_buffer, (mn_size)MN_STATE_BUF) ? 1 : 0;
}

int mnw_state_load(unsigned int size) {
    return missingno_state_deserialize(mn_core(), state_buffer, (mn_size)size) ? 1 : 0;
}
