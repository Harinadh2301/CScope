# CScope C Visualizer

A beta VS Code extension for stepping through local C/C++ runs in an editable source-and-state view.

## Features

- **Visualize Run** builds or launches a local program under GDB/MI without requiring a VS Code debug session.
- Auto-build compiles the selected `main` and helper sources, excluding other `main` entry points.
- Configured build profiles can run CMake, Make, Ninja, or another build command, or trace an existing executable.
- Source tabs follow execution across files. The current line is highlighted; runtime stops and sanitizer findings are shown as errors when mapped.
- Edit source in the visualizer or the native VS Code editor; changes sync to the workspace document and mark the trace stale until rerun.
- Step through the source and watch animated function frames and variable values change.
- Enter program stdin in the visualizer, inspect output, and expand it to full screen.
- Program arguments and stdin are supported. Multi-line stdin can be loaded from a text file.
- **Analyze Run with Sanitizers** builds with AddressSanitizer/UndefinedBehaviorSanitizer and maps supported reports to VS Code diagnostics.

## Build profiles

For a CMake project, configure workspace settings such as:

```json
{
  "cscope.buildCommand": "cmake",
  "cscope.buildArgs": ["--build", "build"],
  "cscope.programPath": "build/bin/my_app.exe",
  "cscope.workingDirectory": "."
}
```

Run **CScope: Visualize Run** and choose the configured build or existing executable profile. `programPath` is relative to `workingDirectory`. The command is launched directly with its argument array, without shell interpolation. Use a wrapper script for complex multi-target or cross-compiled projects, and point `programPath` to its output.

Auto-build remains available for small projects without a build system. If several programs are in the workspace, CScope uses the active file when it defines `main`; otherwise it asks which entrypoint to use.

## Current boundaries

- Stdin is supplied before execution (typed as one line or loaded from a file). Sending new input interactively to a running inferior still needs platform-aware terminal integration.
- Arbitrary build graphs and target inference cannot be safely guessed. The configured build profile lets the project specify the build and executable paths.
- Pointer variables appear as ordinary variables with the value reported by GDB; CScope does not build a separate pointer or heap diagram.
- Sanitizer parsing is unit-tested for AddressSanitizer and UBSan report locations. Full extension-host diagnostic flow and runtime support still depend on the platform compiler and need end-to-end validation per toolchain.
- The embedded source surface has basic C coloring and Tab indentation, not the full language services/editor behavior of Monaco. The normal VS Code editor remains available alongside the trace.

## Run from source

1. Open the CScope project folder in VS Code.
2. Run `npm install` and `npm test`.
3. Press F5 and choose **Extension Development Host**.
4. In the host window, open a C/C++ workspace with GCC/G++ and GDB available and run **CScope: Visualize Run**.

Use the `cscope.gdbPath` and `cscope.compilerPath` settings to select tools. Build-profile settings are described above.

## Package and install

Requirements: Node.js/npm for packaging and GCC/G++ plus GDB for tracing programs.

```powershell
npm install
npm test
npm run package
code --install-extension .\cscope-memory-visualizer-0.1.45.vsix
```

The multi-file example is included for local verification. This release was also exercised in the VS Code extension host on Windows with GCC/GDB using stdin, multiple C files, stepping, output capture, and memory snapshots. Automated checks cover argument parsing, GDB/MI path quoting, main-function detection, and sanitizer location mapping. Publishing to the Marketplace requires a registered publisher account and the public repository URL in package metadata; this project is packaged as a local VSIX and is not published automatically.

The project includes feasibility notes in `docs/spike-notes.md` for environment details and the original architecture experiments.
