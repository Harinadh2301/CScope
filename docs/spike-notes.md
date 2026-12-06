# CScope feasibility spike notes

Date: 2026-12-01

## Environment tested

- Host: Windows x64 with Arch Linux WSL2, VS Code 1.106.1
- VS Code C/C++ extension installed
- Arch was fully upgraded; installed `wget`, Clang, CMake, Node.js, and npm
- Current toolchain after upgrade: GCC 16.2.1, GDB 18.1, Clang 23.1.5, Node 26.13.1, npm 12.2.3, CMake 4.5.1
- VS Code Remote WSL server installed successfully for Arch

## S1/S2: debugger control and state queries

Built the multi-file C example with `gcc -g -O0` and drove GDB through `--interpreter=mi2` without opening VS Code's debug UI. GDB accepted a breakpoint, launched the executable, emitted an asynchronous `*stopped` record containing the full source path and line, and answered `-stack-list-frames` and `-stack-list-variables --all-values`. Stepping into `double_it` moved the reported source from `main.c` to `number.c`, with locals and call frames available.

**Result:** A standalone Visualize Run command can own the debug process and capture source locations / frames without requiring the user to start a VS Code debug session. This experiment used GDB/MI directly, not VS Code's `DebugAdapterTracker` or `DebugSession.customRequest`; those remain a separate adapter-integration experiment. The MI client must correlate asynchronous stop records and command tokens instead of sending a batch of requests and assuming immediate stop.

## S3: live heap tracking

Not attempted yet. GDB function breakpoints on allocators remain unproven and should not gate the first stack-and-variable visualizer. Implement later as explicitly best-effort tracking, or rely on sanitizer reports for confirmed memory errors.

## S4: sanitizer support

Compiled and ran separate use-after-free and leak samples with Clang 23 using `-fsanitize=address,undefined -g -fno-omit-frame-pointer`. AddressSanitizer reported `heap-use-after-free` at the source file and line/column and included both free and allocation frames. LeakSanitizer reported a direct leak and the allocation location at process exit.

**Result:** The sanitizer-based analysis path is feasible on Arch WSL with this toolchain. The extension's parser and VS Code diagnostic mapping still need an extension-host run against these captured reports before claiming end-to-end support.

## Initial architecture decision

- Standalone run: compile / launch under a child GDB/MI process (user does not enter VS Code debug mode).
- Capture snapshots at each MI stop, retaining file URI, line, call frames, and locals.
- Visualizer panel: editable source tabs backed by VS Code workspace documents; active source location receives a translucent highlight; sanitizer/runtime failure locations receive a red highlight.
- A source edit marks the captured run stale. Rerun to create a trace for the edited sources.
- Sanitizer findings are separate from the live trace until run correlation is verified.
- Linux/WSL feasibility is now supported by direct GDB/MI and sanitizer experiments on Arch WSL. End-to-end extension-host behavior, pre-entered stdin, project build profiles, and heap tracking still need validation.

## Remaining feasibility gates

1. Run the extension inside the WSL Extension Development Host and verify the panel/MI process end-to-end.
2. Verify interactive stdin / argv / environment handling and cancellation for child processes.
3. Validate the extension's sanitizer parser and diagnostic/highlight mapping against the captured Clang reports.
4. Decide how project build targets are selected; arbitrary CMake/Make projects cannot be safely inferred from a source file alone.
5. Prototype live heap tracking only after its allocator-breakpoint behavior is measured.

