# Changelog

## 0.1.47
- Capitalize the Marketplace display title as CViz.

## 0.1.46
- Rename the Marketplace display title to cViz and add Harinadh as the author.

## 0.1.45
- Add the project repository, homepage, and issue tracker metadata for distribution.

## 0.1.44
- Finalize Windows stdin/stdout through GDB/MI's inferior TTY, including paths with spaces, and prevent manual Stop from surfacing as an execution error.

## 0.1.43
- Use GDB/MI's inferior TTY command for Windows stdin paths, including paths with spaces.
- Treat a user-stopped run as a stop instead of a runtime error and release completed run state.
- Add argument-quoting coverage and document verified VS Code host behavior and Marketplace prerequisites.

## 0.1.42
- Keep the main memory frame empty at the entry pause, before any source statement has executed.

## 0.1.41
- Keep uninitialized locals as `?` until an executed assignment/input statement writes them.
- Filter GDB's numeric MI exit response out of the program output panel.

## 0.1.40
- Wait for GDB to close before replaying captured Windows stdout, ensuring buffered output is readable before temporary run files are removed.

## 0.1.39
- Drive Run all from completed debugger snapshots so each line appears promptly without timer drift or dropped steps.
- Read stdin and recover the program's stdout through a per-run inferior TTY file on Windows GDB builds that do not honor shell input redirection.

## 0.1.38
- Show a pending callee frame at a function call and retain the returning callee frame for the return arrow.

## 0.1.37
- Clarify the difference between the last executed line and the debugger's next source location.
- Draw a return arrow from a returning function back to its caller and label the returned value.
- Rename the webview header to CScope Visualizer.

## 0.1.36
- Highlight the source statement that just executed, including across function calls and returns; keep the first `main` entry pause unhighlighted.
- Base the step explanation on the executed statement and use the prior frame's value for return explanations.

## 0.1.35
- Step over a function return to the caller's next executable line; continue directly when `main` returns.

## 0.1.34
- Enable Next before startup; its first press launches the run at `main`.
- Skip brace-only source lines and use finish-to-caller when stepping from `return`.
- Keep a visible output placeholder until the program actually writes stdout.

## 0.1.33
- Show an empty `main` memory frame before execution and hide uninitialized/future locals until their declarations run.
- Show a pending `total = ?` during a function call and draw its connector to the callee frame without persistent “Calls …” labels.
- Keep GDB console and breakpoint text out of Program Output; capture inferior stdout only.
- Reduce automatic playback interval and parallelize GDB variable type inspection to shorten step pauses.

## 0.1.32
- Preserve GDB's native inferior stdout stream and replay the captured transcript after exit so the Output panel cannot lose it.

## 0.1.31
- Hide uninitialized and not-yet-declared locals in each memory snapshot, including comma-separated declarations.

## 0.1.30
- Hide locals until execution passes their declaration line, preventing future-variable garbage values in memory frames.
- Start collecting program output as soon as the inferior launches to avoid missing output emitted around a stop transition.

## 0.1.29
- Capture the `main` entry breakpoint as the first snapshot instead of silently advancing into its first statement.
- Slow automatic Run all playback so source line transitions are easier to follow.

## 0.1.28
- Preserve initialized locals and function parameters when filtering variables at the active declaration line.

## 0.1.27
- Hide local variables until their declaration line has executed, avoiding misleading uninitialized memory values.
- Explain function entry calls and variable initialization timing more clearly.

## 0.1.26
- Focus the source editor group containing CScope before maximizing the visualizer.

## 0.1.25
- Preserve source-level stepping through `main` and user function calls.
- Keep compiler/runtime startup and shutdown frames out of the memory diagram.
- Map clickable memory frames to their real GDB stack frame indices.

## 0.1.24
- Start GDB only after the user enters stdin and presses Run all.
- Use VS Code's maximize editor group action for the full visualizer layout.

## 0.1.23
- Focus the visualizer editor group before expanding it for full-screen presentation.

## 0.1.22
- Maximize the visualizer editor group and close the bottom panel when a run opens.
- Show call arguments and return values on animated memory diagram transitions.

## 0.1.21
- Keep the full-editor visualizer focused as execution steps move across files.

## 0.1.20
- Open the visualizer in the main editor area and add a full-screen toggle.
- Add in-panel stdin input and segmented execution-step progress.
- Animate call frames, local variables, function calls, and returns in a memory diagram.
- Rework the screen into Code, Input, Output, Memory, and Explanation sections.

## 0.1.19
- Rework the visualizer around a Programiz-style explanation, output, and memory layout.
- Keep variables and call frames visible without pointer/address diagrams.
- Show the currently paused source statement in the explanation pane.

## 0.1.18

- Simplify the live visualization around source stepping, variables, call stack, and program output.
- Remove the pointer target/link panels and the extra GDB memory/address queries they required.
- Show error details only when a sanitizer finding or unexpected runtime stop occurs.

## 0.1.17

- Fix configured build profiles so discovered source files are loaded into the visualizer alongside the selected executable.
- Add a regression test suite for argument parsing, `main` selection, and sanitizer source mapping.

## 0.1.16

- Add configurable build command and existing-executable profiles for Make, CMake, Ninja, and custom projects.
- Support multi-line stdin from a text file, show best-effort pointer dereferences, and add Tab indentation to the embedded editor.
- Extract pure parsing helpers and add tests for arguments, entrypoint detection, and sanitizer source mapping.

## 0.1.15

- Verify multi-file compilation and stepping across `main.c` and a helper source file in the VS Code UI on Windows.
- Confirm separate `main` entry points are excluded from the selected program and program output is captured cleanly.
- Document local VSIX packaging and current deployment requirements.

## 0.1.14

- Filter the remaining GDB line-number diagnostic text from program output.

## 0.1.9

- Continue skipping initialized `main` declarations on GDB source-step stops as well as the initial breakpoint.

## 0.1.8

- Skip all consecutive initialized local declarations at the start of `main`, so the initial snapshot does not capture the next local before its initializer runs.

## 0.1.7

- Fix entry snapshot detection when GDB's source path differs from VS Code's file URI, preventing uninitialized local values from appearing at the start of a run.

## 0.1.6

- Refresh the visualizer with theme-aware C syntax colors, clearer source and state panels, a more readable execution toolbar, and a responsive layout.
- Keep playback controls synchronized with the trace and show program output inside the visualizer.

## 0.1.5

- Skip `main` entry stops on consecutive initialized local declarations so the initial trace does not present pre-initialization stack bytes as real values.

## 0.1.4

- Find a visible C/C++ editor if the command runs before VS Code restores the active editor after reload.

## 0.1.3

- Scroll both source views to each new execution snapshot and reveal the active line in the VS Code editor.
- Report the paused source location instead of leaving the status at "Running to main".

## 0.1.2

- Remove a GDB setting unsupported by older MinGW GDB releases.

## 0.1.1

- Select one program entry point when a workspace contains multiple `main` functions, avoiding duplicate-main linker errors.
- Supply pre-entered stdin to Visualize Run.
- Remove a duplicate stdin prompt from Analyze Run.

## 0.1.0

- Initial VS Code extension prototype with standalone GDB/MI execution, editable source pane, stepping, recorded snapshots, and call-stack/local display.

## 0.1.10
- Show captured inferior output in the visualizer when GDB emits it through the console stream.


## 0.1.11
- Capture GDB inferior stdout in a run-specific file so it appears even when the Windows console does not forward it as MI target output.
- Filter common GDB stepping status from the visualizer's program-output panel.


## 0.1.12
- Capture unprefixed inferior stdout lines emitted by Windows GDB/MI.
- Ignore raw GDB stepping diagnostics in the program-output panel.


## 0.1.13
- Filter continuation lines from GDB's line-number stepping diagnostics.

