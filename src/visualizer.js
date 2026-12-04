(() => {
  const vscode = acquireVsCodeApi();
  let files = {}, selected = '', snapshots = [], current = 0, failed = null, findings = [], programOutput = '';
  let playTimer = null, editTimer = null, running = false, traceEnded = false, started = false;
  const tabs = document.getElementById('tabs');
  const edit = document.getElementById('edit');
  const render = document.getElementById('render');
  const status = document.getElementById('status');
  const progressSteps = document.getElementById('progressSteps');
  const play = document.getElementById('play');
  const playLabel = document.getElementById('playLabel');
  const stepBadge = document.getElementById('stepBadge');
  const outputElement = document.getElementById('programOutput');
  const explanationElement = document.getElementById('explanation');
  const stdinInput = document.getElementById('stdinInput');
  const inputHint = document.getElementById('inputHint');
  const memoryCanvas = document.getElementById('memoryCanvas');

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function highlightLine(line) {
    const pattern = /(^\s*#.*$|\/\/.*|\/\*.*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:if|else|switch|case|default|for|while|do|break|continue|return|goto|sizeof|typedef|extern|static|register|volatile|const|inline|restrict|_Atomic)\b|\b(?:void|char|short|int|long|float|double|signed|unsigned|struct|union|enum|bool|_Bool)\b|\b(?:0[xX][0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)[uUlLfF]*\b)/g;
    let html = '', last = 0, match;
    while ((match = pattern.exec(line))) {
      html += escapeHtml(line.slice(last, match.index));
      const token = match[0];
      let kind = '';
      if (/^\s*#/.test(token)) kind = 'preprocessor';
      else if (/^\/\//.test(token) || /^\/\*/.test(token)) kind = 'comment';
      else if (/^["']/.test(token)) kind = 'string';
      else if (/^(?:if|else|switch|case|default|for|while|do|break|continue|return|goto|sizeof|typedef|extern|static|register|volatile|const|inline|restrict|_Atomic)$/.test(token)) kind = 'keyword';
      else if (/^(?:void|char|short|int|long|float|double|signed|unsigned|struct|union|enum|bool|_Bool)$/.test(token)) kind = 'type';
      else if (/^(?:0[xX]|\d)/.test(token)) kind = 'number';
      html += kind ? '<span class="tok-' + kind + '">' + escapeHtml(token) + '</span>' : escapeHtml(token);
      last = match.index + token.length;
    }
    return html + escapeHtml(line.slice(last));
  }

  function flushEdit() {
    if (!editTimer) return;
    clearTimeout(editTimer);
    editTimer = null;
    const file = files[selected];
    if (file) vscode.postMessage({ type: 'edit', uri: file.uri, text: file.text });
  }

  function renderTabs() {
    tabs.replaceChildren();
    Object.values(files).forEach(file => {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'tab' + (file.uri === selected ? ' active' : '');
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', file.uri === selected ? 'true' : 'false');
      tab.title = file.uri;
      const name = document.createElement('span');
      name.className = 'tabName';
      name.textContent = file.name;
      tab.append(name);
      tab.onclick = () => { flushEdit(); selected = file.uri; draw(); };
      tabs.append(tab);
    });
  }

  function draw() {
    renderTabs();
    const file = files[selected];
    if (!file) { edit.value = ''; render.replaceChildren(); paint(); if (!snapshots.length) renderMemory({ frames: [] }); return; }
    edit.value = file.text;
    paint();
    if (!snapshots.length) renderMemory({ frames: [] });
  }

  function paint() {
    const snapshot = snapshots[current];
    const highlighted = snapshot?.executedLocation;
    const activeLine = highlighted && highlighted.uri === selected ? Number(highlighted.line) : 0;
    const lines = edit.value.split('\n');
    render.innerHTML = lines.map((line, index) => {
      const lineNumber = index + 1;
      const classes = ['line'];
      if (lineNumber === activeLine) classes.push('active');
      if (failed && failed.uri === selected && lineNumber === failed.line) classes.push('failed');
      return '<span class="' + classes.join(' ') + '"><span class="gutter">' + lineNumber + '</span>' + highlightLine(line || ' ') + '</span>';
    }).join('');
    render.scrollTop = edit.scrollTop;
    render.scrollLeft = edit.scrollLeft;
    document.getElementById('stepBadge').textContent = snapshot ? 'STEP ' + (current + 1) + ' / ' + snapshots.length : 'WAITING';
    progressSteps.replaceChildren();
    snapshots.forEach((_, index) => {
      const segment = document.createElement('button');
      segment.type = 'button';
      segment.className = 'progressStep' + (index < current ? ' done' : '') + (index === current ? ' current' : '') + (failed && index === current ? ' failed' : '');
      segment.title = 'Go to step ' + (index + 1);
      segment.setAttribute('aria-label', segment.title);
      segment.onclick = () => selectStep(index);
      progressSteps.append(segment);
    });
    document.getElementById('prev').disabled = current <= 0 || !snapshots.length;
    document.getElementById('step').disabled = traceEnded;
    document.getElementById('stop').disabled = !started || traceEnded;
    play.disabled = traceEnded;
    playLabel.textContent = running ? 'Pause' : started ? 'Run all' : 'Run all';
    play.querySelector('.buttonIcon').textContent = running ? 'Ⅱ' : '▶';
    stepBadge.className = 'stepBadge' + (failed ? ' error' : snapshot ? ' live' : '');
  }

  function revealLine(line) {
    const y = Math.max(0, ((Number(line) || 1) - 3) * 21.45);
    edit.scrollTop = y;
    render.scrollTop = y;
  }

  function selectStep(index) {
    if (index < 0 || index >= snapshots.length) return;
    current = index;
    const snapshot = snapshots[current];
    const highlighted = snapshot.executedLocation || snapshot.location;
    if (highlighted.uri && files[highlighted.uri]) { selected = highlighted.uri; draw(); }
    revealLine(highlighted.line);
    showState(snapshot);
    paint();
  }

  function setRunning(value) {
    running = value;
    if (playTimer) { clearTimeout(playTimer); playTimer = null; }
    playLabel.textContent = running ? 'Pause' : 'Continue';
    play.querySelector('.buttonIcon').textContent = running ? 'Ⅱ' : '▶';
    play.classList.toggle('isRunning', running);
  }

  function schedulePlaybackStep(delay = 80) {
    if (!running || traceEnded || playTimer) return;
    playTimer = setTimeout(() => {
      playTimer = null;
      if (running && !traceEnded) vscode.postMessage({ type: 'step' });
    }, delay);
  }

  function beginPlayback() {
    if (running) { setRunning(false); return; }
    if (!started) { vscode.postMessage({ type: 'start', input: stdinInput.value }); return; }
    if (!snapshots.length) { vscode.postMessage({ type: 'continue' }); return; }
    setRunning(true);
    schedulePlaybackStep(0);
  }

  const svgNode = (name, attrs = {}, text = '') => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name);
    Object.entries(attrs).forEach(([key, value]) => node.setAttribute(key, value));
    if (text) node.textContent = text;
    return node;
  };

  function visibleVariables(frame, snapshot, index) {
    // At the first pause in main, execution has not entered the function body.
    // GDB can report arbitrary stack contents for locals at that point.
    if (index === 0 && !snapshot.executedLocation) return [];
    const variables = frame?.variables || (index === 0 ? snapshot.variables || [] : []);
    const source = files[frame?.uri || snapshot.location.uri]?.text;
    if (!source) return variables;
    const declarationLine = Number(frame?.line || (index === 0 ? snapshot.location.line : 0));
    if (!declarationLine) return variables;
    const lines = source.split('\n');
    const visible = variables.filter(variable => {
      const name = String(variable.name || '');
      if (!name) return true;
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const declarationPattern = /^\s*(?:(?:const|volatile|static|register|unsigned|signed|long|short)\s+)*(?:struct\s+\w+|union\s+\w+|enum\s+\w+|[A-Za-z_]\w*)\s+(.+?);/;
      let declaredAt = 0;
      let variableDeclaration = '';
      for (let line = 0; line < lines.length; line++) {
        const code = lines[line].replace(/\/\/.*$/, '').trimStart();
        const declaration = code.match(declarationPattern);
        if (!declaration) continue;
        const declarators = [];
        let start = 0, depth = 0;
        for (let i = 0; i < declaration[1].length; i++) {
          const ch = declaration[1][i];
          if (ch === '(' || ch === '[') depth++;
          else if (ch === ')' || ch === ']') depth--;
          else if (ch === ',' && depth === 0) { declarators.push(declaration[1].slice(start, i)); start = i + 1; }
        }
        declarators.push(declaration[1].slice(start));
        variableDeclaration = declarators.find(part => new RegExp(`^\\s*(?:\\*+\\s*)?${escaped}\\b`).test(part)) || '';
        if (variableDeclaration) { declaredAt = line + 1; break; }
      }
      // GDB reports future locals as raw stack contents. Show a value only
      // after execution has passed its declaration/initializer line.
      if (!declaredAt || declaredAt >= declarationLine) return !declaredAt;
      if (!/=/.test(variableDeclaration)) {
        const assigned = lines.slice(declaredAt, Math.max(declaredAt, declarationLine - 1)).some(line => {
          const code = line.replace(/\/\/.*$/, '');
          return new RegExp(`(?:\\b${escaped}\\s*(?:=(?!=)|\\+\\+|--)|(?:\\+\\+|--)\\s*\\b${escaped}\\b|\\b(?:scanf|fscanf)\\s*\\([^;]*&\\s*${escaped}\\b)`).test(code);
        });
        if (!assigned) variable.value = '?';
      }
      return true;
    });
    const currentLine = lines[declarationLine - 1] || '';
    const callDeclaration = currentLine.match(/\b(int|char|short|long|float|double|unsigned|struct\s+\w+|[A-Za-z_]\w*)\s+(\w+)\s*=\s*([A-Za-z_]\w*)\s*\(/);
    if (callDeclaration) {
      const [, type, name, callee] = callDeclaration;
      const topFunction = snapshot.frames?.[0]?.func;
      const isCallLine = index === 0 && Number(snapshot.location?.line) === declarationLine && topFunction === frame?.func;
      const isInsideCall = index > 0 && topFunction === callee;
      if ((isCallLine || isInsideCall) && !visible.some(variable => variable.name === name)) visible.push({ name, type, value: '?', pendingCall: true });
    }
    return visible;
  }

  function explain(snapshot) {
    const execution = snapshot.executedLocation;
    if (!execution) return 'Paused at main entry. Press Next to execute the first statement.';
    const line = Number(execution.line) || 1;
    const sourceFile = files[execution.uri];
    const sourceLine = sourceFile && sourceFile.text.split('\n')[line - 1] || '';
    const code = sourceLine.trim();
    const frames = snapshot.frames || [];
    const fn = execution.func || frames[0]?.func || 'program';
    const previous = snapshots[current - 1];
    const currentValues = Object.fromEntries(visibleVariables(frames[0], snapshot, 0).map(item => [item.name, item.value]));
    if (frames.length > 1 && (!previous || frames.length > (previous.frames || []).length || frames[0]?.func !== previous.frames?.[0]?.func)) {
      const caller = frames[1];
      const callerLine = files[caller.uri]?.text.split('\n')[Number(caller.line) - 1] || '';
      const escaped = String(fn).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const call = callerLine.match(new RegExp(`\\b${escaped}\\s*\\(([^)]*)\\)`));
      const args = call ? call[1].split(',').map(value => value.trim()).filter(Boolean).map(value => {
        const variable = (caller.variables || []).find(item => item.name === value);
        return variable ? variable.value : value;
      }) : [];
      return `Calls ${fn}()${args.length ? ` with ${args.join(' and ')}` : ''}.`;
    }
    if (/^return\b/.test(code)) {
      const name = code.match(/^return\s+(.+?)\s*;/)?.[1] || '';
      const priorValues = previous ? Object.fromEntries(visibleVariables(previous.frames?.[0], previous, 0).map(item => [item.name, item.value])) : {};
      const value = name in currentValues ? currentValues[name] : name in priorValues ? priorValues[name] : name;
      return fn === 'main' ? `main() returns ${value}, so the program ends.` : `Returns ${value} to the calling function.`;
    }
    const declaration = code.match(/\b(int|char|short|long|float|double|unsigned|struct\s+\w+)\s+(\w+)\s*=\s*(.+?);/);
    if (declaration) {
      const [, type, name, expression] = declaration;
      const call = expression.match(/([A-Za-z_]\w*)\s*\(([^()]*)\)/);
      if (call) {
        return `Declares ${type} variable ${name} and waits for ${call[1]}() to return.`;
      }
      if (!(name in currentValues)) return `Declares ${type} variable ${name}; its initializer runs on this step.`;
      const value = currentValues[name];
      return `Declares ${type} variable ${name} and stores ${value} in it.`;
    }
    const assignment = code.match(/^(\w+)\s*=\s*(.+?);/);
    if (assignment) {
      const value = currentValues[assignment[1]] ?? assignment[2];
      return `Updates ${assignment[1]} to ${value}.`;
    }
    const call = code.match(/\b(printf|puts|scanf|fgets)\s*\(/);
    if (call && ['printf', 'puts'].includes(call[1])) return 'Writes text to the program output.';
    if (previous && frames.length > (previous.frames || []).length) return `Calls ${frames[0]?.func || 'a function'} and pauses inside it.`;
    if (previous && frames.length < (previous.frames || []).length) return `Returns from ${previous.frames?.[0]?.func || 'the function'} to ${fn}.`;
    return code ? `Executes this statement in ${fn}: ${code}` : `Paused in ${fn} at line ${line}.`;
  }

  function renderMemory(snapshot) {
    const svg = svgNode('svg', { viewBox: '0 0 820 520', role: 'img', 'aria-label': 'Function call frames and local variables' });
    const defs = svgNode('defs');
    const marker = svgNode('marker', { id: 'arrowHead', markerWidth: 8, markerHeight: 8, refX: 6, refY: 3, orient: 'auto' });
    marker.append(svgNode('path', { d: 'M0,0 L0,6 L6,3 z', fill: '#17b8ef' })); defs.append(marker); svg.append(defs);
    const stack = (snapshot.frames || []).slice(0, 7);
    if (!stack.length) {
      const emptyFrame = svgNode('svg', { viewBox: '0 0 820 520', role: 'img', 'aria-label': 'Empty main function frame' });
      emptyFrame.append(svgNode('rect', { x: 48, y: 24, width: 320, height: 78, rx: 3, class: 'frameOutline current' }));
      emptyFrame.append(svgNode('text', { x: 60, y: 45, class: 'frameTitle' }, 'main'));
      emptyFrame.append(svgNode('text', { x: 296, y: 45, class: 'frameBadge' }, 'FUNCTION'));
      memoryCanvas.replaceChildren(emptyFrame); return;
    }
    const ordered = stack.map((frame, index) => ({ frame, index })).reverse();
    const previous = snapshots[current - 1];
    const previousFrames = previous?.frames || [];
    let y = 24;
    const layouts = [];
    ordered.forEach(({ frame, index }, depth) => {
      const x = 48 + Math.min(depth, 4) * 42;
      const vars = visibleVariables(frame, snapshot, index);
      const height = 44 + Math.max(vars.length, 1) * 34;
      layouts.push({ x, y, width: 320, height, frame, index, vars, depth });
      y += height + 56;
    });

    // At a call-site pause, GDB has not entered the callee yet. Draw a
    // provisional callee frame so a pending `total = add(...)` is visible.
    const pendingLayout = layouts.find(layout => layout.vars.some(variable => variable.pendingCall));
    if (pendingLayout) {
      const callLine = files[pendingLayout.frame.uri || snapshot.location.uri]?.text.split('\n')[Number(pendingLayout.frame.line || snapshot.location.line) - 1] || '';
      const callMatch = callLine.match(/=\s*([A-Za-z_]\w*)\s*\(([^()]*)\)/);
      const callee = callMatch?.[1];
      const alreadyActive = layouts.some(layout => layout.frame.func === callee);
      if (callee && !alreadyActive) {
        let params = '';
        let calleeUri = pendingLayout.frame.uri || snapshot.location.uri;
        for (const file of Object.values(files)) {
          const escapedCallee = callee.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const definition = file.text.match(new RegExp(`\\b${escapedCallee}\\s*\\(([^)]*)\\)\\s*\\{`));
          if (definition) { params = definition[1]; calleeUri = file.uri; break; }
        }
        const callerValues = Object.fromEntries(pendingLayout.vars.map(variable => [variable.name, variable.value]));
        const argumentsList = callMatch[2].split(',').map(value => value.trim());
        const parameters = params.split(',').map(value => value.trim()).filter(value => value && value !== 'void');
        const variables = parameters.map((parameter, index) => {
          const match = parameter.match(/(.+?)([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?$/);
          const argument = argumentsList[index] || '?';
          return match ? { type: match[1].trim(), name: match[2], value: callerValues[argument] ?? argument } : null;
        }).filter(Boolean);
        const frame = { func: callee, uri: calleeUri, variables };
        const x = pendingLayout.x + 42, top = pendingLayout.y + pendingLayout.height + 56;
        const height = 44 + Math.max(variables.length, 1) * 34;
        layouts.push({ x, y: top, width: 320, height, frame, index: -1, vars: variables, depth: layouts.length, ghostKind: 'pending', badge: 'PENDING' });
      }
    }

    // On the first pause after a return, the live GDB stack has already
    // removed the callee. Keep its previous frame as a visual return frame.
    const executed = snapshot.executedLocation;
    const executedSource = executed && files[executed.uri]?.text.split('\n')[Number(executed.line) - 1] || '';
    const returnedFrame = previousFrames.find(frame => frame.func === executed?.func) || previousFrames[0];
    const callerFrame = stack[0];
    const callerLayout = layouts.find(layout => layout.frame.func === callerFrame?.func && !layout.ghostKind);
    let returnLayout;
    if (/^\s*return\b/.test(executedSource) && returnedFrame && callerLayout && executed.func !== callerFrame?.func) {
      const vars = (returnedFrame.variables || []).map(variable => ({ ...variable }));
      const frame = { ...returnedFrame, variables: vars, line: executed.line };
      const x = callerLayout.x + 42, top = callerLayout.y + callerLayout.height + 56;
      const height = 44 + Math.max(vars.length, 1) * 34;
      returnLayout = { x, y: top, width: 320, height, frame, index: -1, vars, depth: layouts.length, ghostKind: 'return', badge: 'RETURN' };
      layouts.push(returnLayout);
    }
    const contentBottom = Math.max(y, ...layouts.map(layout => layout.y + layout.height + 20));
    const viewHeight = Math.max(520, contentBottom);
    svg.setAttribute('viewBox', `0 0 820 ${viewHeight}`);
    svg.setAttribute('height', String(viewHeight));
    layouts.forEach((layout, depth) => {
      if (depth === layouts.length - 1) return;
      const child = layouts[depth + 1];
      if (child.ghostKind === 'return') return;
      const pending = layout.vars.find(variable => variable.pendingCall);
      const row = pending ? layout.vars.indexOf(pending) : -1;
      const fromX = pending ? layout.x + layout.width - 70 : layout.x + layout.width - 22;
      const fromY = pending ? layout.y + 47 + row * 34 : layout.y + layout.height - 3;
      const toX = child.x + child.width / 2, toY = child.y + 3;
      svg.append(svgNode('path', { d: `M ${fromX} ${fromY} C ${fromX + 95} ${fromY + 18}, ${toX + 115} ${toY - 30}, ${toX} ${toY}`, class: 'callArrow', 'marker-end': 'url(#arrowHead)' }));
    });
    if (returnLayout && callerLayout) {
      const expression = executedSource.trim().match(/^return\s+(.+?)\s*;/)?.[1] || '';
      const returnedVariable = returnedFrame.variables?.find(variable => variable.name === expression);
      const returnValue = returnedVariable ? returnedVariable.value : expression || 'void';
      const startX = returnLayout.x + returnLayout.width / 2;
      const startY = returnLayout.y - 2;
      const endX = callerLayout.x + callerLayout.width - 18;
      const endY = callerLayout.y + callerLayout.height + 2;
      svg.append(svgNode('path', {
        d: `M ${startX} ${startY} C ${startX + 150} ${startY - 8}, ${endX + 120} ${endY + 28}, ${endX} ${endY}`,
        class: 'returnArrow', 'marker-end': 'url(#arrowHead)'
      }));
      svg.append(svgNode('text', { x: endX + 8, y: returnLayout.y - 12, class: 'returnLabel' }, `Returns ${returnValue} → ${callerFrame.func || 'caller'}`));
    }
    layouts.forEach(layout => {
      const { frame, index, vars, x, y: top, width, height } = layout;
      const group = svgNode('g', { class: 'memoryFrame' + (index === 0 ? ' current' : '') + (layout.ghostKind ? ' ghostFrame' : ''), ...(layout.ghostKind ? {} : { tabindex: 0, role: 'button' }), 'aria-label': `${frame.func || 'function'}${layout.ghostKind === 'return' ? ' returning' : layout.ghostKind === 'pending' ? ' pending call' : ''} stack frame` });
      group.append(svgNode('rect', { x, y: top, width, height, rx: 3, class: 'frameOutline' }));
      group.append(svgNode('text', { x: x + 12, y: top + 21, class: 'frameTitle' }, `${frame.func || '(unknown)'}${frame.line ? ` · ${frame.line}` : ''}`));
      group.append(svgNode('text', { x: x + width - 72, y: top + 21, class: 'frameBadge' }, layout.badge || 'FUNCTION'));
      const priorFrame = previousFrames.find(item => item.func === frame.func);
      vars.forEach((variable, row) => {
        const vy = top + 32 + row * 34;
        const prior = priorFrame?.variables?.find(item => item.name === variable.name);
        const changed = prior && String(prior.value) !== String(variable.value);
        group.append(svgNode('rect', { x: x + 10, y: vy, width: width - 20, height: 30, rx: 2, class: 'varBox' + (changed ? ' changed' : '') }));
        group.append(svgNode('line', { x1: x + 169, y1: vy, x2: x + 169, y2: vy + 30, stroke: '#58637a' }));
        group.append(svgNode('text', { x: x + 18, y: vy + 13, class: 'varName' }, variable.name.length > 19 ? variable.name.slice(0, 18) + '…' : variable.name));
        group.append(svgNode('text', { x: x + 18, y: vy + 25, class: 'varType' }, variable.type || 'value'));
        const value = String(variable.value ?? '?');
        group.append(svgNode('text', { x: x + 180, y: vy + 19, class: 'varValue' }, value.length > 17 ? value.slice(0, 16) + '…' : value));
      });
      const choose = () => {
        document.querySelectorAll('.memoryFrame').forEach(node => node.classList.remove('selected'));
        group.classList.add('selected');
        vscode.postMessage({ type: 'selectFrame', index: frame.gdbIndex ?? index, snapshotIndex: index, uri: frame.uri || snapshot.location.uri, line: Number(frame.line) || 1 });
      };
      if (!layout.ghostKind) {
        group.addEventListener('click', choose);
        group.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(); } });
      }
      svg.append(group);
    });
    memoryCanvas.replaceChildren(svg);
  }

  function showState(snapshot) {
    const sourceFile = files[snapshot.location.uri];
    const sourceLine = sourceFile && sourceFile.text.split('\n')[Number(snapshot.location.line) - 1];
    explanationElement.textContent = explain(snapshot);
    outputElement.textContent = programOutput || 'Program output will appear here.';
    renderMemory(snapshot);
    if (findings.length) {
      const alert = document.createElement('div'); alert.className = 'findings';
      alert.textContent = findings.map(item => `${item.kind}: ${item.message} (${item.file}:${item.line})`).join('\n');
      memoryCanvas.prepend(alert);
    }
  }

  edit.addEventListener('input', () => {
    const file = files[selected]; if (!file) return;
    file.text = edit.value; paint(); clearTimeout(editTimer);
    const uri = file.uri, text = file.text;
    editTimer = setTimeout(() => { vscode.postMessage({ type: 'edit', uri, text }); editTimer = null; }, 250);
  });
  edit.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    event.preventDefault();
    const start = edit.selectionStart, end = edit.selectionEnd;
    const insertion = '    ';
    edit.setRangeText(insertion, start, end, 'end');
    edit.dispatchEvent(new Event('input', { bubbles: true }));
  });
  edit.addEventListener('scroll', () => { render.scrollTop = edit.scrollTop; render.scrollLeft = edit.scrollLeft; });
  document.getElementById('prev').onclick = () => selectStep(current - 1);
  document.getElementById('step').onclick = () => {
    setRunning(false);
    if (!started) vscode.postMessage({ type: 'start', input: stdinInput.value });
    else vscode.postMessage({ type: 'step' });
  };
  play.onclick = beginPlayback;
  document.getElementById('stop').onclick = () => { traceEnded = true; setRunning(false); vscode.postMessage({ type: 'stop' }); status.textContent = 'Run stopped'; paint(); };
  document.getElementById('fullscreen').onclick = () => vscode.postMessage({ type: 'fullscreen' });

  window.addEventListener('message', event => {
    const message = event.data;
    if (message.type === 'init') { files = message.files || {}; selected = message.active || Object.keys(files)[0]; stdinInput.value = message.input || ''; draw(); }
    else if (message.type === 'started') {
      started = true; stdinInput.disabled = true; inputHint.textContent = 'Input locked for this run. Start a new trace to change it.'; paint();
    } else if (message.type === 'fullscreen') {
      status.textContent = message.enabled ? 'Full screen on · press F11 to exit' : 'Full screen off';
    }
    else if (message.type === 'addFile') { files[message.file.uri] = message.file; renderTabs(); }
    else if (message.type === 'snapshot') {
      traceEnded = false;
      snapshots.push(message); current = snapshots.length - 1;
      failed = message.location && message.reason && message.reason !== 'end-stepping-range' && message.reason !== 'breakpoint-hit' ? message.location : null;
      if (message.location.uri && files[message.location.uri]) selected = message.location.uri;
      if (failed) { setRunning(false); stepBadge.className = 'stepBadge error'; }
      selectStep(current);
      if (running) schedulePlaybackStep();
    } else if (message.type === 'selectSource') {
      selected = message.uri;
      if (snapshots[current]) { snapshots[current].location.uri = message.uri; snapshots[current].location.line = Number(message.line) || 1; }
      draw(); revealLine(message.line);
    } else if (message.type === 'frameState') {
      if (snapshots[current] && snapshots[current].frames?.[message.index]) snapshots[current].frames[message.index].variables = message.variables || [];
      if (snapshots[current]) showState(snapshots[current]);
    } else if (message.type === 'findings') {
      findings = message.findings || [];
      if (findings.length) { failed = { uri: findings[0].uri, line: findings[0].line }; selected = failed.uri; setRunning(false); }
      if (snapshots[current]) showState(snapshots[current]);
      draw();
    } else if (message.type === 'status') {
      status.textContent = message.text; status.title = message.text;
    } else if (message.type === 'programOutput') {
      programOutput += message.text;
      outputElement.textContent = programOutput;
      outputElement.scrollTop = outputElement.scrollHeight;
      if (snapshots[current]) showState(snapshots[current]);
    } else if (message.type === 'programOutputReset') {
      programOutput = '';
      outputElement.textContent = 'Program output will appear here.';
      if (snapshots[current]) showState(snapshots[current]);
    } else if (message.type === 'stale') {
      document.getElementById('stale').textContent = 'Trace out of date';
    } else if (message.type === 'error') {
      status.textContent = message.text; status.title = message.text; failed = snapshots[current] && snapshots[current].location; traceEnded = true; setRunning(false); paint();
    } else if (message.type === 'ended') {
      status.textContent = message.code === 0 || message.code === undefined ? 'Program ended' : 'Program exited with code ' + message.code;
      explanationElement.textContent = message.code === 0 || message.code === undefined
        ? 'Program finished successfully. Review the final output and recorded steps.'
        : `Program exited with code ${message.code}. Review the output and the last recorded source step.`;
      traceEnded = true; setRunning(false); paint();
    } else if (message.type === 'edited' && files[message.uri]) files[message.uri].text = message.text;
  });

  vscode.postMessage({ type: 'ready' });
})();
