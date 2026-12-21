# Custom Rive (`.riv`) Assets for Airalogy Web Shell

Drop Rive state-machine binaries exported from [rive.app](https://rive.app/) into this folder (`packages/web-shell/src/assets/rive/`). Vite auto-discovers them at build/dev time with zero 404s and lazily loads the local `@rive-app/canvas` WASM runtime:

- `assay-status.riv` — State machine `"State Machine 1"` with numeric input `status` (`0 = standby`, `1 = running`, `2 = pass`, `3 = fail`, `4 = stale`) or boolean inputs `running`, `pass`, `fail`.
- `empty-bench.riv` — Guided empty-state state machine for Projects / Protocols / Results onboarding.
