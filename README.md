# MissingNo Web

A browser frontend for [MissingNo-core](../MissingNo), the dependency-free Game Boy emulator written in C99. The core is compiled to WebAssembly and runs locally in the page; ROMs, battery saves, save states, and settings stay on the device. Nothing is uploaded.

## Run it

The app is static HTML, CSS, and ES modules, with no package manager or build step for the frontend. Serve the directory over HTTP so the browser can load the WebAssembly module and ES modules:

```sh
make serve
# open http://localhost:4173
```

Any static file server works, for example `python3 -m http.server 4173`. Opening `index.html` directly from `file://` will not work because browsers block module and WASM fetches there.

## Rebuild the WebAssembly core

`missingno.wasm` is checked in and loaded at startup. To rebuild it from the C99 core:

```sh
make wasm
```

The build compiles the C99 sources with `clang --target=wasm32` and links them with a WebAssembly linker. The checked-in `missingno.wasm` was built with `rust-lld` from a Rust toolchain, but any compatible linker works: set `WASM_LD=/path/to/linker` when running `make wasm` (if unset, the Makefile looks for `rust-lld`). By default the sources are read from `../MissingNo`; override that with `CORE_DIR=/path/to/MissingNo make wasm`. `make clean` removes the built module and temporary objects.

The boundary between the page and the core is `wasm/missingno_wasm.c`. It exposes the ROM staging buffer, core initialization, one-frame execution, framebuffer and cartridge RAM pointers, and save-state serialization.

## Features

- **Dynamic tiling desktop:** the Library (home) opens alone at startup. Opening another window splits the focused tile along its longer edge, closing a window hands its space back to its sibling, and focused windows determine where the next tile goes. There are no preset window positions. Drag the gutter between tiles to resize them, or double-click a gutter to split it evenly. **Restore all windows** rebuilds a full tiled layout. At `1260px` and below, open windows stack in a single scrollable column.
- **Mobile layout:** on detected mobile devices the shell switches to a compact single-column layout.
- **On-screen controls:** on detected mobile devices, a compact control deck sits directly inside the **Screen** window beneath the display, so the D-pad, A/B, Start, and Select buttons stay with the game instead of taking another window. Multi-touch is supported, controls are disabled until a ROM is loaded, and fullscreen keeps them visible.
- **Open ROMs locally:** use the file picker (or `Ctrl+O` / `Cmd+O`), drop a `.gb` or `.gbc` file anywhere on the page, or press **Try test ROM** for an original built-in scrolling cartridge. Loading a ROM opens the Screen window beside the active tile.
- **Cartridge inspection:** shows mapper, title, declared ROM and save RAM sizes, battery presence, video mode, header/logo/global-checksum verification, and a warning for Game Boy Color-only carts.
- **Accurate frame pacing:** runs at 59.7275 fps (154 × 456 cycles at 4,194,304 Hz), with optional whole-number scaling.
- **Controls:** keyboard and standard gamepads work without setup, and detected mobile devices get on-screen buttons in the Screen window. The default gamepad layout uses the right face button for A, the bottom face button for B, shoulders/triggers for fast-forward, and Start/Select.
- **Fast-forward:** hold the fast key or shoulder button for the selected 2×, 4×, or 8× speed, or latch it from the screen bar.
- **Pause and overlays:** pause from the screen bar or with Escape/P. The overlay offers Resume, Quick save, and Quick load. Opening the controls dialog or losing window focus pauses playback (the latter can be disabled).
- **Save states:** four slots per game with screenshots and timestamps, plus quick save/load (`F5` / `F8`).
- **Battery saves:** cartridge RAM is checked every 60 frames, settled before writing, and restored when the same ROM is opened again. Reset preserves RAM only for battery-backed cartridges, matching a real power cycle; a non-battery cartridge's RAM is cleared.
- **Library:** opened games are remembered in this browser with a recent screenshot so they can be reopened without picking the file again. Removing a game from the library keeps its saves and battery data.
- **Settings:** five palettes (Pea green, Grey, Pocket, Berry, Ice), whole-number scaling, pause-on-blur, fast-forward speed, and key rebinding with automatic swapping on conflicts.
- **Fullscreen:** scales the game screen to the viewport from the screen bar or `F11`.

### Default keys

| Action | Key |
| --- | --- |
| D-pad | Arrow keys |
| A | Z |
| B | X |
| Start | Enter |
| Select | Right Shift |
| Fast-forward | Tab |
| Pause | P or Escape |
| Quick save | F5 |
| Quick load | F8 |
| Fullscreen | F11 |
| Open ROM | Ctrl+O / Cmd+O |

Bindings can be changed under **Settings → Change keys**.

## ROM validation and limits

Validation is shared in behavior with MissingNo-desktop:

- Files larger than 8 MiB are rejected before reading.
- The file must be at least 0x150 bytes to contain a cartridge header.
- Supported mappers: ROM only, MBC1, MBC2, MBC3 (including timer/RTC variants), and MBC5. MMM01, MBC6, MBC7, Game Boy Camera, TAMA5, HuC3, HuC1, and unknown mapper values are rejected with a specific message.
- Declared ROM size must be known and no larger than 2 MiB; a file shorter than its header's declared size is rejected as incomplete.
- The header's Nintendo logo, header checksum, and global checksum are checked and reported as `OK:` or `WARN:` statuses. Games with logo or checksum differences still run.
- Game Boy Color-only cartridges (`0xC0` flag) are flagged in the cartridge panel and with a toast; they run in DMG mode.

## Storage and privacy

- **IndexedDB (`missingno-web`)** holds four object stores: `games` (ROM bytes and library metadata), `pictures` (packed library thumbnails), `battery` (cartridge RAM per ROM), and `states` (four save slots per ROM).
- **localStorage (`missingno-web-settings`)** holds the selected palette, scaling/blur/speed options, and key bindings.
- Game identity is the CRC-32 of the ROM file, so renaming a file does not lose its saves. Saves remain even if the game is removed from the library.
- Everything runs client-side. The page makes no network requests for ROMs or saves; fonts are bundled under `assets/fonts/`. If IndexedDB is unavailable, the app falls back to in-memory storage for the session.
- Clearing site data for the page deletes the library, settings, battery saves, and save states.

## License

This project is licensed under the MIT license. See LICENSE file for more details.
