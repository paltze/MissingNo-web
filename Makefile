CORE_DIR ?= ../MissingNo
CC = clang
WASM_LD ?= $(shell find "$$HOME/.rustup/toolchains" -path '*/lib/rustlib/*/bin/rust-lld' 2>/dev/null | head -n 1)

CORE_SOURCES := $(wildcard $(CORE_DIR)/src/*.c)
SOURCES := $(CORE_SOURCES) wasm/missingno_wasm.c
OBJECTS := $(patsubst %.c,build/%.o,$(notdir $(SOURCES)))

EXPORTS := \
	mnw_rom_capacity mnw_rom_buffer mnw_rom_size mnw_ram_size \
	mnw_core_size mnw_init mnw_verify mnw_title \
	mnw_framebuffer mnw_cart_ram mnw_tick mnw_run_frame \
	mnw_state_size mnw_state_buffer mnw_state_save mnw_state_load

CFLAGS := --target=wasm32 -std=c99 -O3 -flto -ffreestanding -fno-builtin \
	-Wno-typedef-redefinition \
	-I$(CORE_DIR)/include -I$(CORE_DIR)/src -I$(CORE_DIR)/src/internal

.PHONY: all wasm clean serve

all: wasm

wasm: missingno.wasm

missingno.wasm: $(SOURCES) wasm/missingno_wasm.c
	@test -n "$(WASM_LD)" || (echo "rust-lld not found; install a Rust toolchain or set WASM_LD" >&2; exit 1)
	@mkdir -p build/obj
	@for src in $(SOURCES); do \
		obj="build/obj/$$(basename $$src .c).o"; \
		$(CC) $(CFLAGS) -c "$$src" -o "$$obj" || exit 1; \
	done
	@objs="$$(for src in $(SOURCES); do printf 'build/obj/%s.o ' "$$(basename $$src .c)"; done)"; \
	$(WASM_LD) -flavor wasm --no-entry --export-memory -z stack-size=131072 \
		$(addprefix --export=,$(EXPORTS)) $$objs -o $@
	@rm -rf build
	@echo "built $@ ($$(wc -c < $@) bytes)"

serve:
	python3 -m http.server 4173

clean:
	rm -f missingno.wasm
	rm -rf build
