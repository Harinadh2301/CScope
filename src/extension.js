const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { promisify } = require('util');
const { splitArgs, hasMainDefinition, parseSanitizerFindings, quoteMiArgument } = require('./core');
const execFileAsync = promisify(execFile);

let activeRun;
let output;
let diagnostics;

function activate(context) {
  output = vscode.window.createOutputChannel('CScope');
  diagnostics = vscode.languages.createDiagnosticCollection('cscope');
  context.subscriptions.push(output);
  context.subscriptions.push(diagnostics);
  context.subscriptions.push(vscode.commands.registerCommand('cscope.visualizeRun', visualizeRun));
  context.subscriptions.push(vscode.commands.registerCommand('cscope.analyzeRun', analyzeRun));
  context.subscriptions.push(vscode.commands.registerCommand('cscope.stopRun', stopRun));
}

async function analyzeRun() {
  const editor = getCSourceEditor();
  const folder = editor && vscode.workspace.getWorkspaceFolder(editor.document.uri);
  if (!editor || !folder || !['c', 'cpp', 'objective-c', 'objective-cpp'].includes(editor.document.languageId)) {
    vscode.window.showWarningMessage('Open a C/C++ source file in a project folder before analyzing.');
    return;
  }
  await vscode.workspace.saveAll(false);
  const sourceSet = await resolveProgramSources(folder.uri.fsPath, editor.document.uri.fsPath);
  if (!sourceSet) return;
  const sourceFiles = sourceSet.sources;
  const config = vscode.workspace.getConfiguration('cscope');
  const compiler = config.get('compilerPath') || (sourceFiles.some(f => /\.(cc|cpp|cxx|mm)$/i.test(f)) ? 'g++' : 'gcc');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cscope-asan-'));
  const exePath = path.join(tempDir, process.platform === 'win32' ? 'analyzed.exe' : 'analyzed');
  const args = ['-g', '-O1', '-fno-omit-frame-pointer', '-fsanitize=address,undefined', ...sourceFiles, '-o', exePath];
  output.clear(); output.show(true); output.appendLine(`Building sanitizer run with ${compiler}`);
  logExcludedEntries(sourceSet.excluded);
  try {
    const result = await execFileAsync(compiler, args, { cwd: folder.uri.fsPath, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
    if (result.stderr) output.appendLine(result.stderr);
  } catch (e) {
    output.appendLine(e.stderr || e.message);
    fs.rmSync(tempDir, { recursive: true, force: true });
    vscode.window.showErrorMessage('Sanitizer build failed. This compiler/platform may not provide the requested runtimes. See CScope output.');
    return;
  }
  const argsText = await vscode.window.showInputBox({ prompt: 'Program arguments (optional)', placeHolder: 'arg1 "argument with spaces"' });
  if (argsText === undefined) { fs.rmSync(tempDir, { recursive: true, force: true }); return; }
  const input = await collectProgramInput();
  if (input === undefined) { fs.rmSync(tempDir, { recursive: true, force: true }); return; }
  diagnostics.clear();
  output.appendLine('Running the instrumented executable locally…');
  const proc = spawn(exePath, splitArgs(argsText), { cwd: folder.uri.fsPath, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  proc.stdout.setEncoding('utf8'); proc.stderr.setEncoding('utf8');
  proc.stdout.on('data', chunk => { stdout += chunk; }); proc.stderr.on('data', chunk => { stderr += chunk; });
  proc.stdin.end(input);
  const timeout = setTimeout(() => proc.kill(), 30000);
  proc.on('error', err => { clearTimeout(timeout); output.appendLine(err.message); fs.rmSync(tempDir, { recursive: true, force: true }); });
  proc.on('close', code => {
    clearTimeout(timeout);
    if (stdout) output.appendLine(`Program output:\n${stdout}`);
    if (stderr) output.appendLine(stderr);
    const findings = parseSanitizerFindings(stderr, folder.uri.fsPath);
    const byUri = new Map();
    for (const finding of findings) {
      const uri = vscode.Uri.file(finding.file);
      const range = new vscode.Range(new vscode.Position(finding.line - 1, Math.max(0, finding.column - 1)), new vscode.Position(finding.line - 1, Math.max(1, finding.column)));
      const diagnostic = new vscode.Diagnostic(range, finding.message, vscode.DiagnosticSeverity.Error);
      diagnostic.source = 'CScope sanitizer'; diagnostic.code = finding.kind;
      const list = byUri.get(uri.toString()) || []; list.push(diagnostic); byUri.set(uri.toString(), list);
    }
    for (const [uri, list] of byUri) diagnostics.set(vscode.Uri.parse(uri), list);
    if (!findings.length && code === 0) vscode.window.showInformationMessage('CScope sanitizer run completed with no supported memory errors reported.');
    else if (findings.length) vscode.window.showWarningMessage(`CScope found ${findings.length} sanitizer location(s). See Problems and CScope output.`);
    else vscode.window.showWarningMessage(`Instrumented program exited with code ${code}; no source-mapped sanitizer finding was parsed.`);
    if (activeRun) activeRun.panel.webview.postMessage({ type: 'findings', findings: findings.map(f => ({ ...f, uri: vscode.Uri.file(f.file).toString() })) });
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) {}
  });
}

async function visualizeRun() {
  if (activeRun) stopRun();
  const editor = getCSourceEditor();
  if (!editor || !['c', 'cpp', 'objective-c', 'objective-cpp'].includes(editor.document.languageId)) {
    vscode.window.showWarningMessage('Open a C or C++ source file, then run CScope: Visualize Run.');
    return;
  }
  const folder = vscode.workspace.getWorkspaceFolder(editor.document.uri);
  if (!folder) {
    vscode.window.showErrorMessage('Open a project folder before starting CScope.');
    return;
  }
  await vscode.workspace.saveAll(false);
  const config = vscode.workspace.getConfiguration('cscope');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cscope-'));
  let sourceSet, sourceFiles = [], exePath, cwd = folder.uri.fsPath;
  output.clear();
  try {
    const mode = await chooseBuildMode(config);
    if (!mode) { fs.rmSync(tempDir, { recursive: true, force: true }); return; }
    if (mode === 'simple') {
      sourceSet = await resolveProgramSources(folder.uri.fsPath, editor.document.uri.fsPath);
      if (!sourceSet) { fs.rmSync(tempDir, { recursive: true, force: true }); return; }
      sourceFiles = sourceSet.sources;
      if (!sourceFiles.length) throw new Error('CScope could not find C/C++ source files in this workspace.');
      exePath = path.join(tempDir, process.platform === 'win32' ? 'program.exe' : 'program');
      const compiler = config.get('compilerPath') || (sourceFiles.some(f => /\.(cc|cpp|cxx|mm)$/i.test(f)) ? 'g++' : 'gcc');
      const compileArgs = ['-g', '-O0', '-fno-omit-frame-pointer', ...sourceFiles, '-o', exePath];
      output.appendLine(`Building ${sourceFiles.length} source file(s) with ${compiler}`);
      logExcludedEntries(sourceSet.excluded);
      const result = await execFileAsync(compiler, compileArgs, { cwd, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
      if (result.stdout) output.appendLine(result.stdout);
      if (result.stderr) output.appendLine(result.stderr);
    } else {
      const programPath = config.get('programPath', '');
      if (!programPath) throw new Error('Set cscope.programPath in workspace settings before using a configured build or executable.');
      cwd = resolveWorkspacePath(folder.uri.fsPath, config.get('workingDirectory', '')) || folder.uri.fsPath;
      if (mode === 'custom') {
        const command = config.get('buildCommand', '');
        const args = config.get('buildArgs', []);
        if (!command) throw new Error('Set cscope.buildCommand (for example cmake) and cscope.buildArgs (for example ["--build", "build"]).');
        output.appendLine(`Running configured build: ${command} ${args.join(' ')}`);
        const result = await execFileAsync(command, args, { cwd, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
        if (result.stdout) output.appendLine(result.stdout);
        if (result.stderr) output.appendLine(result.stderr);
      }
      exePath = resolveWorkspacePath(cwd, programPath);
      if (!exePath || !fs.existsSync(exePath)) throw new Error(`Configured executable not found: ${programPath}`);
      sourceFiles = await discoverWorkspaceSources(folder.uri.fsPath, config.get('maxSourceFiles', 100));
      output.appendLine(`Using executable ${path.relative(folder.uri.fsPath, exePath)}`);
    }
  } catch (e) {
    output.appendLine(e.stderr || e.message);
    fs.rmSync(tempDir, { recursive: true, force: true });
    vscode.window.showErrorMessage('CScope could not prepare the program. Check the CScope output and build settings.');
    return;
  }
  const argsText = await vscode.window.showInputBox({ prompt: 'Program arguments (optional)', placeHolder: 'arg1 "argument with spaces"' });
  if (argsText === undefined) { fs.rmSync(tempDir, { recursive: true, force: true }); return; }
  const stdinPath = path.join(tempDir, 'stdin.txt');
  const panel = vscode.window.createWebviewPanel('cscope.visualizer', 'CScope Visualizer', vscode.ViewColumn.One, { enableScripts: true, retainContextWhenHidden: true });
  const files = await loadSourceContents(folder, sourceFiles);
  panel.webview.html = getHtml(panel.webview);
  await vscode.commands.executeCommand('workbench.action.closePanel').catch(() => {});
  panel.reveal(vscode.ViewColumn.One, false);
  await vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup').catch(() => {});
  panel.reveal(vscode.ViewColumn.One, false);
  await vscode.commands.executeCommand('workbench.action.toggleMaximizeEditorGroup').catch(() => {});
  const run = new GdbRun({ panel, tempDir, exePath, stdinPath, cwd: folder.uri.fsPath, files, root: folder.uri.fsPath, args: splitArgs(argsText), gdb: config.get('gdbPath') || 'gdb' });
  activeRun = run;
  panel.onDidDispose(() => { if (activeRun === run) stopRun(); });
}

async function chooseBuildMode(config) {
  const items = [{ label: 'Auto-build workspace sources', value: 'simple', description: 'GCC/G++ compiles the selected main and helper files' }];
  if (config.get('buildCommand', '') && config.get('programPath', '')) items.push({ label: 'Configured build command', value: 'custom', description: 'Run your Make, CMake, Ninja, or other configured build command' });
  if (config.get('programPath', '')) items.push({ label: 'Use existing executable', value: 'existing', description: 'Use cscope.programPath without rebuilding' });
  const choice = await vscode.window.showQuickPick(items, { placeHolder: 'Choose how CScope should prepare this program' });
  return choice && choice.value;
}

function resolveWorkspacePath(root, value) {
  return value ? path.resolve(root, value) : '';
}

async function discoverWorkspaceSources(root, max = 100) {
  const skip = new Set(['.git', '.vscode', 'node_modules', 'build', 'dist', 'out', 'target', 'vendor']);
  const sources = [];
  function walk(dir) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const entry of entries) {
      if (sources.length >= max) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && !skip.has(entry.name)) walk(full);
      else if (entry.isFile() && /\.(c|cc|cpp|cxx)$/i.test(entry.name)) sources.push(full);
    }
  }
  walk(root);
  return [...new Set(sources)];
}

function getCSourceEditor() {
  const supported = editor => editor && ['c', 'cpp', 'objective-c', 'objective-cpp'].includes(editor.document.languageId);
  const active = vscode.window.activeTextEditor;
  return supported(active) ? active : vscode.window.visibleTextEditors.find(supported);
}

async function resolveProgramSources(root, activeFile) {
  const max = vscode.workspace.getConfiguration('cscope').get('maxSourceFiles', 100);
  const skip = new Set(['.git', '.vscode', 'node_modules', 'build', 'dist', 'out', 'target', 'vendor']);
  const results = [];
  function walk(dir) {
    if (results.length >= max) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const entry of entries) {
      if (results.length >= max) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && !skip.has(entry.name)) walk(full);
      else if (entry.isFile() && /\.(c|cc|cpp|cxx)$/i.test(entry.name)) results.push(full);
    }
  }
  walk(root);
  if (!results.includes(activeFile)) results.unshift(activeFile);
  const allFiles = [...new Set(results)].slice(0, max);
  const entrypoints = allFiles.filter(file => {
    try { return hasMainDefinition(fs.readFileSync(file, 'utf8')); } catch (_) { return false; }
  });
  const active = path.resolve(activeFile);
  let entrypoint = entrypoints.find(file => path.resolve(file) === active);
  if (!entrypoint && entrypoints.length === 1) entrypoint = entrypoints[0];
  if (!entrypoint && entrypoints.length > 1) {
    const choice = await vscode.window.showQuickPick(entrypoints.map(file => ({ label: vscode.workspace.asRelativePath(vscode.Uri.file(file), false), description: file, file })), {
      placeHolder: 'This workspace has multiple C/C++ programs. Choose the main file to visualize.'
    });
    if (!choice) return undefined;
    entrypoint = choice.file;
  }
  if (!entrypoint) entrypoint = activeFile;
  const excluded = entrypoints.filter(file => path.resolve(file) !== path.resolve(entrypoint));
  const sources = [entrypoint, ...allFiles.filter(file => !entrypoints.some(main => path.resolve(main) === path.resolve(file)) && path.resolve(file) !== path.resolve(entrypoint))];
  return { sources, entrypoint, excluded };
}

function logExcludedEntries(files) {
  if (!files.length) return;
  const names = files.map(file => vscode.workspace.asRelativePath(vscode.Uri.file(file), false));
  output.appendLine(`Skipping other program entry point(s): ${names.join(', ')}`);
}

async function loadSourceContents(folder, files) {
  const map = {};
  for (const file of files) {
    const uri = vscode.Uri.file(file);
    try {
      const doc = await vscode.workspace.openTextDocument(uri);
      map[uri.toString()] = { uri: uri.toString(), name: vscode.workspace.asRelativePath(uri, false), text: doc.getText() };
    } catch (_) {}
  }
  return map;
}

function stopRun() {
  if (!activeRun) return;
  const run = activeRun; activeRun = undefined;
  run.stop();
}

class GdbRun {
  constructor(opts) {
    Object.assign(this, opts);
    this.proc = undefined;
    this.seq = 0;
    this.pending = new Map();
    this.buffer = '';
    this.step = 0;
    this.busy = false;
    this.running = false;
    this.stopped = false;
    this.started = false;
    this.inferiorStarted = false;
    this.finishing = false;
    this.programExitCode = 0;
    this.capturedOutput = '';
    this.usesInferiorTtyFile = process.platform === 'win32';
    this.inputByteLength = 0;
    this.redirectedOutputOffset = 0;
    this.panel.webview.onDidReceiveMessage(msg => this.onMessage(msg));
  }
  start() {
    this.proc = spawn(this.gdb, ['--interpreter=mi2', '--nx', '--quiet'], { cwd: this.cwd, windowsHide: true });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', data => this.onData(data));
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', data => output.appendLine(data.trimEnd()));
    this.proc.on('error', err => this.fail(`Could not start GDB (${this.gdb}): ${err.message}`));
    this.proc.on('exit', (code, signal) => {
      if (this.finishing) {
        this.captureRedirectedOutput();
        if (this.capturedOutput) {
          this.panel.webview.postMessage({ type: 'programOutputReset' });
          this.panel.webview.postMessage({ type: 'programOutput', text: this.capturedOutput });
        }
        this.panel.webview.postMessage({ type: 'ended', code: this.programExitCode, signal });
      } else if (!this.stopped) {
        this.stopped = true;
        this.panel.webview.postMessage({ type: 'ended', code, signal });
      }
      clearTimeout(this.finishTimer);
      if (activeRun === this) activeRun = undefined;
      try { fs.rmSync(this.tempDir, { recursive: true, force: true }); } catch (_) {}
    });
    this.initialize();
  }
  async initialize() {
    this.running = true;
    try {
      await this.command(`-file-exec-and-symbols ${miQuote(this.exePath)}`);
      if (this.args.length) await this.command(`-exec-arguments ${this.args.map(miQuote).join(' ')}`);
      await this.command('-break-insert main');
      if (this.usesInferiorTtyFile) {
        const ttyPath = this.stdinPath.replace(/\\/g, '/');
        await this.command(`-inferior-tty-set ${quoteMiArgument(ttyPath)}`);
        this.proc.stdin.write(`${++this.seq}-exec-run\n`);
      } else {
        this.proc.stdin.write(`${++this.seq}-interpreter-exec console ${miQuote(`run < ${shellQuote(this.stdinPath)}`)}\n`);
      }
      this.panel.webview.postMessage({ type: 'status', text: 'Running to main…' });
    } catch (e) { this.fail(e.message); }
  }
  command(text) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`GDB timed out: ${text}`)); }, 10000);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(`${id}${text}\n`);
    });
  }
  onData(data) {
    this.buffer += data;
    const lines = this.buffer.split(/\r?\n/); this.buffer = lines.pop();
    for (const line of lines) this.onLine(line);
  }
  onLine(line) {
    if (!line) return;
    const match = line.match(/^(\d+)\^(done|running|error)(?:,(.*))?$/);
    if (match) {
      const id = Number(match[1]), pending = this.pending.get(id);
      if (pending) {
        clearTimeout(pending.timer); this.pending.delete(id);
        if (match[2] === 'error') pending.reject(new Error(miString((match[3] || '').match(/msg="((?:\\.|[^"])*)"/)?.[1] || 'GDB request failed')));
        else pending.resolve(match[3] || '');
      }
      return;
    }
    if (line.startsWith('@')) this.publishProgramOutput(miString(line.slice(1).replace(/^"|"$/g, '')));
    if (line.startsWith('~')) {
      output.append(miString(line.slice(1).replace(/^"|"$/g, '')));
    }
    if (line.startsWith('*stopped,')) {
      this.running = false;
      if (extractQuoted(line, 'reason') === 'breakpoint-hit' && /func="main"/.test(line)) this.inferiorStarted = true;
      this.capture(line);
    }
    // Some Windows GDB builds write inferior stdout as plain lines in the MI
    // process stream instead of wrapping it in an @ target-stream record.
    if (this.inferiorStarted && line && !/^(?:\(gdb\)|\d+\^|[=+*^@~&])/.test(line) && !/^\s*Single stepping until exit from function\b/.test(line) && !/which has no line number information/.test(line)) {
      this.publishProgramOutput(line + '\n');
    }
  }
  publishProgramOutput(text) {
    if (!text) return;
    this.capturedOutput += text;
    output.append(text);
    this.panel.webview.postMessage({ type: 'programOutput', text });
  }
  captureRedirectedOutput() {
    if (!this.usesInferiorTtyFile) return;
    if (!fs.existsSync(this.stdinPath)) return;
    try {
      const data = fs.readFileSync(this.stdinPath);
      if (data.length <= this.redirectedOutputOffset) return;
      const text = data.subarray(this.redirectedOutputOffset).toString('utf8');
      this.redirectedOutputOffset = data.length;
      this.publishProgramOutput(text);
    } catch (_) {}
  }
  async capture(stopLine) {
    if (this.busy || this.stopped) return;
    const reason = extractQuoted(stopLine, 'reason');
    if (reason === 'exited' || reason === 'exited-normally') {
      this.captureRedirectedOutput();
      const exitCode = extractQuoted(stopLine, 'exit-code');
      this.finish(exitCode ? Number.parseInt(exitCode, 10) : 0);
      return;
    }
    // Record the main breakpoint itself. Do not auto-step into the first
    // statement: the user must see main's entry, then advance one source line
    // at a time with Next (or watch the same sequence with Run all).
    const stoppedLocation = parseFrame(stopLine.slice(stopLine.indexOf('frame=') + 6));
    if (isRuntimeFrame(stoppedLocation, this.root)) {
      this.running = true;
      this.command('-exec-continue').catch(e => { this.running = false; this.fail(e.message); });
      return;
    }
    if (this.isBraceOnly(stoppedLocation)) {
      this.running = true;
      this.command('-exec-step').catch(e => { this.running = false; this.fail(e.message); });
      return;
    }
    this.captureRedirectedOutput();
    this.busy = true; this.step++;
    try {
      const location = parseFrame(stopLine.slice(stopLine.indexOf('frame=') + 6));
      const framesReply = await this.command('-stack-list-frames');
      const varsReply = await this.command('-stack-list-variables --all-values');
      const frameMatches = [...framesReply.matchAll(/frame=\{([^{}]*)\}/g)].map((m, index) => {
        const frame = parseFrame(m[1]);
        frame.gdbIndex = index;
        if (frame.fullname) { try { frame.uri = vscode.Uri.file(frame.fullname).toString(); } catch (_) {} }
        return frame;
      }).filter(frame => frame && !isRuntimeFrame(frame, this.root)).slice(0, 7);
      const variableMatches = [...varsReply.matchAll(/\{name="((?:\\.|[^"])*)"(?:,arg="[^"]*")?,value="((?:\\.|[^"])*)"\}/g)].map(m => ({ name: miString(m[1]), value: miString(m[2]) }));
      const variables = await this.inspectVariables(variableMatches);
      if (frameMatches[0]) frameMatches[0].variables = variables;
      for (let index = 1; index < frameMatches.length; index++) {
        await this.command(`-stack-select-frame ${frameMatches[index].gdbIndex}`);
        const reply = await this.command('-stack-list-variables --all-values');
        const frameVariables = [...reply.matchAll(/\{name="((?:\\.|[^"])*)"(?:,arg="[^"]*")?,value="((?:\\.|[^"])*)"\}/g)].map(m => ({ name: miString(m[1]), value: miString(m[2]) }));
        frameMatches[index].variables = await this.inspectVariables(frameVariables);
      }
      if (frameMatches.length > 1) await this.command('-stack-select-frame 0');
      const active = location || frameMatches[0] || {};
      const fileUri = active.fullname ? vscode.Uri.file(active.fullname).toString() : undefined;
      const snapshotLocation = { uri: fileUri, file: active.file, line: Number(active.line) || 1 };
      // GDB stops before the next source statement executes. Preserve the
      // previous pause location so the UI can highlight the statement that
      // just ran, while `location` continues to describe the current PC.
      const previous = this.currentSnapshot;
      const executedLocation = previous ? {
        ...previous.location,
        func: previous.frames?.[0]?.func
      } : null;
      const snap = { type: 'snapshot', step: this.step, location: snapshotLocation, executedLocation, frames: frameMatches, variables, reason };
      this.currentSnapshot = snap;
      if (snap.location.uri && !this.files[snap.location.uri]) {
        try {
          const uri = vscode.Uri.parse(snap.location.uri), doc = await vscode.workspace.openTextDocument(uri);
          this.files[snap.location.uri] = { uri: snap.location.uri, name: vscode.workspace.asRelativePath(uri, false), text: doc.getText() };
          this.panel.webview.postMessage({ type: 'addFile', file: this.files[snap.location.uri] });
        } catch (_) { this.files[snap.location.uri] = { uri: snap.location.uri, name: path.basename(active.fullname || active.file), text: '// Source unavailable in this workspace.' }; }
      }
      this.panel.webview.postMessage(snap);
      const shortName = frame => path.basename(frame.file || frame.fullname || frame.uri || '') || 'source';
      const nextLocation = `${shortName(active)}:${Number(active.line) || 1}`;
      const lastExecuted = snap.executedLocation;
      const statusText = lastExecuted
        ? `Last executed ${shortName(lastExecuted)}:${lastExecuted.line} · next ${nextLocation}`
        : `At ${active.func || 'main'} entry · next ${nextLocation}`;
      this.panel.webview.postMessage({ type: 'status', text: statusText });
    } catch (e) { this.fail(e.message); }
    finally { this.busy = false; }
  }
  async inspectVariables(variables) {
    const result = variables.slice(0, 64).map(v => ({ ...v, type: '' }));
    const varObjects = [];
    await Promise.all(result.map(async v => {
        if (!/^[A-Za-z_]\w*$/.test(v.name)) return;
        try {
          const reply = await this.command(`-var-create - * ${v.name}`);
          const type = reply.match(/(?:^|,)type="((?:\\.|[^"])*)"/)?.[1];
          if (type) v.type = miString(type);
          const obj = reply.match(/(?:^|,)name="([^"]+)"/)?.[1];
          if (obj) varObjects.push(obj);
        } catch (_) {}
    }));
    await Promise.all(varObjects.map(name => this.command(`-var-delete ${name}`).catch(() => {})));
    return result;
  }
  isBraceOnly(frame) {
    if (!frame?.fullname || !Number(frame.line)) return false;
    let source;
    try {
      const uri = vscode.Uri.file(frame.fullname).toString();
      source = this.files[uri]?.text;
    } catch (_) {}
    if (source === undefined) {
      try { source = fs.readFileSync(frame.fullname, 'utf8'); } catch (_) { return false; }
    }
    const line = source.split(/\r?\n/)[Number(frame.line) - 1] || '';
    return /^\s*[{}]\s*(?:(?:\/\/.*)|(?:\/\*.*\*\/))?$/.test(line);
  }
  async onMessage(msg) {
    if (msg.type === 'ready') {
      this.panel.webview.postMessage({ type: 'init', files: this.files, active: vscode.window.activeTextEditor?.document.uri.toString(), input: '' });
      return;
    }
    if (msg.type === 'start') {
      if (this.started || this.stopped) return;
      try {
        let input = String(msg.input || '');
        if (input && !input.endsWith('\n')) input += '\n';
        fs.writeFileSync(this.stdinPath, input, 'utf8');
        this.inputByteLength = Buffer.byteLength(input, 'utf8');
        this.redirectedOutputOffset = this.inputByteLength;
        this.started = true;
        this.panel.webview.postMessage({ type: 'started' });
        this.start();
      } catch (e) { this.fail(`Could not prepare program input: ${e.message}`); }
    } else if (msg.type === 'fullscreen') {
      vscode.commands.executeCommand('workbench.action.toggleFullScreen').then(
        () => this.panel.webview.postMessage({ type: 'status', text: 'Full screen toggled · press F11 to exit' }),
        e => this.panel.webview.postMessage({ type: 'error', text: `Could not toggle full screen: ${e.message}` })
      );
    } else if (msg.type === 'step') {
      if (this.busy || this.running || this.stopped) return;
      if (!this.currentSnapshot) return;
      this.running = true;
      const file = this.files[this.currentSnapshot.location.uri];
      const sourceLine = file?.text.split(/\r?\n/)[Number(this.currentSnapshot.location.line) - 1] || '';
      const isReturn = /^\s*return\b/.test(sourceLine);
      const activeFunction = this.currentSnapshot.frames?.[0]?.func;
      const command = isReturn ? (activeFunction === 'main' ? '-exec-continue' : '-exec-next') : '-exec-step';
      this.command(command).catch(e => { this.running = false; this.fail(e.message); });
    } else if (msg.type === 'continue') {
      if (this.busy || this.running || this.stopped) return;
      this.running = true;
      this.command('-exec-continue').catch(e => { this.running = false; this.fail(e.message); });
    } else if (msg.type === 'stop') stopRun();
    else if (msg.type === 'edit') await this.applyEdit(msg);
    else if (msg.type === 'selectFrame') await this.selectFrame(msg);
  }
  async selectFrame(msg) {
    if (this.busy || this.running || this.stopped) return;
    try {
      await this.command(`-stack-select-frame ${Number(msg.index) || 0}`);
      const reply = await this.command('-stack-list-variables --all-values');
      const rawVariables = [...reply.matchAll(/\{name="((?:\\.|[^"])*)"(?:,arg="[^"]*")?,value="((?:\\.|[^"])*)"\}/g)].map(m => ({ name: miString(m[1]), value: miString(m[2]) }));
      const variables = await this.inspectVariables(rawVariables);
      await this.command('-stack-select-frame 0');
      if (this.currentSnapshot?.frames?.[msg.snapshotIndex]) this.currentSnapshot.frames[msg.snapshotIndex].variables = variables;
      if (msg.uri) this.panel.webview.postMessage({ type: 'selectSource', uri: msg.uri, line: msg.line });
      this.panel.webview.postMessage({ type: 'frameState', index: msg.snapshotIndex, variables });
    } catch (e) { this.panel.webview.postMessage({ type: 'error', text: `Could not inspect this stack frame: ${e.message}` }); }
  }
  async applyEdit(msg) {
    try {
      const uri = vscode.Uri.parse(msg.uri), doc = await vscode.workspace.openTextDocument(uri);
      const edit = new vscode.WorkspaceEdit(); edit.replace(uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), msg.text);
      await vscode.workspace.applyEdit(edit);
      this.panel.webview.postMessage({ type: 'edited', uri: msg.uri, text: doc.getText() });
      this.panel.webview.postMessage({ type: 'stale' });
    } catch (e) { this.panel.webview.postMessage({ type: 'error', text: `Could not update source: ${e.message}` }); }
  }
  finish(code = 0) {
    if (this.finishing) return;
    this.finishing = true;
    this.programExitCode = code;
    this.captureRedirectedOutput();
    this.stopped = true;
    if (this.proc && !this.proc.killed) {
      this.proc.stdin.write(`${++this.seq}-gdb-exit\n`);
      this.finishTimer = setTimeout(() => { if (!this.proc.killed) this.proc.kill(); }, 2000);
    } else {
      this.panel.webview.postMessage({ type: 'ended', code });
      try { fs.rmSync(this.tempDir, { recursive: true, force: true }); } catch (_) {}
    }
  }
  fail(message) {
    if (this.stopped) return;
    output.appendLine(message);
    this.panel.webview.postMessage({ type: 'error', text: message });
    this.stop();
  }
  stop() {
    this.stopped = true;
    clearTimeout(this.finishTimer);
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('Run stopped')); }
    this.pending.clear();
    if (this.proc && !this.proc.killed) this.proc.kill();
    try { fs.rmSync(this.tempDir, { recursive: true, force: true }); } catch (_) {}
  }
}

function parseFrame(text) {
  const out = {};
  for (const m of text.matchAll(/([A-Za-z_-]+)="((?:\\.|[^"])*)"/g)) out[m[1]] = miString(m[2]);
  return out;
}
function isRuntimeFrame(frame, root) {
  const name = frame?.func || '';
  if (/^(?:mainCRTStartup|__tmainCRTStartup|__scrt_common_main(?:_seh)?|__register_frame_info|__do_global_dtors_aux|frame_dummy|_start|__libc_start_main|_init|_fini)$/.test(name)) return true;
  if (!root || !frame?.fullname) return false;
  const relative = path.relative(path.resolve(root), path.resolve(frame.fullname));
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
}
function extractQuoted(text, key) { const m = text.match(new RegExp(`${key}="((?:\\\\.|[^"])*)"`)); return m ? miString(m[1]) : ''; }
function miQuote(value) { return quoteMiArgument(value); }
function miString(value) { return String(value || '').replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t').replace(/\\"/g, '"').replace(/\\\\/g, '\\'); }
function shellQuote(value) { return `'${String(value).replace(/'/g, `'\\''`)}'`; }

function getHtml(webview) {
  const nonce = String(Date.now());
  const html = fs.readFileSync(path.join(__dirname, 'visualizer.html'), 'utf8');
  const css = webview.asWebviewUri(vscode.Uri.file(path.join(__dirname, 'visualizer.css'))).toString();
  const script = webview.asWebviewUri(vscode.Uri.file(path.join(__dirname, 'visualizer.js'))).toString();
  return html.replaceAll('__NONCE__', nonce).replaceAll('__CSP_SOURCE__', webview.cspSource).replace('__CSS_URI__', css).replace('__SCRIPT_URI__', script);
}
function deactivate() { stopRun(); }
module.exports = { activate, deactivate };
