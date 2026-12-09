const path = require('path');

function splitArgs(input = '') {
  const found = input.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
  return found.map(value => value.replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_, doubleQuoted, singleQuoted) => doubleQuoted ?? singleQuoted));
}

function quoteMiArgument(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function hasMainDefinition(source) {
  const code = stripCCommentsAndStrings(source);
  return /\bmain\s*\([^;{}]*\)\s*(?:__attribute__\s*\(\([^;{}]*\)\)\s*)?\{/m.test(code);
}

function stripCCommentsAndStrings(source) {
  let out = '', state = 'code';
  for (let i = 0; i < source.length; i++) {
    const ch = source[i], next = source[i + 1];
    if (state === 'code') {
      if (ch === '/' && next === '/') { out += '  '; i++; state = 'line'; }
      else if (ch === '/' && next === '*') { out += '  '; i++; state = 'block'; }
      else if (ch === '"' || ch === "'") { out += ' '; state = ch === '"' ? 'string' : 'char'; }
      else out += ch;
    } else if (state === 'line') {
      if (ch === '\n') { out += '\n'; state = 'code'; } else out += ' ';
    } else if (state === 'block') {
      if (ch === '*' && next === '/') { out += '  '; i++; state = 'code'; }
      else out += ch === '\n' ? '\n' : ' ';
    } else if (ch === '\\') {
      out += '  ';
      if (i + 1 < source.length) { out += source[i + 1] === '\n' ? '\n' : ' '; i++; }
    } else if ((state === 'string' && ch === '"') || (state === 'char' && ch === "'")) { out += ' '; state = 'code'; }
    else out += ch === '\n' ? '\n' : ' ';
  }
  return out;
}

function parseSanitizerFindings(stderr, root) {
  const kindMatch = stderr.match(/ERROR: AddressSanitizer: ([^\s]+)/i);
  let kind = kindMatch ? kindMatch[1].toLowerCase() : '';
  if (/LeakSanitizer: detected memory leaks/i.test(stderr)) kind = 'memory-leak';
  if (/runtime error:/i.test(stderr) && !kind) kind = 'undefined-behavior';
  if (!kind) return [];
  const found = new Map();
  for (const line of stderr.split(/\r?\n/)) {
    let match;
    if (line.includes('runtime error:')) match = line.match(/^(.+):(\d+):(\d+):\s+runtime error:\s+(.+)$/);
    else if (/^\s*#\d+/.test(line)) match = line.match(/(?:^|\s)([A-Za-z]:[\\/].+|\/[^:]+):(\d+):(\d+)(?:\s|$)/);
    if (!match) continue;
    const reportedFile = match[1].trim();
    const windowsPath = /^[A-Za-z]:[\\/]/.test(reportedFile) || /^\\\\/.test(reportedFile);
    const windowsRoot = /^[A-Za-z]:[\\/]/.test(root) || /^\\\\/.test(root);
    if (windowsPath !== windowsRoot) continue;
    const pathApi = windowsPath ? path.win32 : path;
    if (!pathApi.isAbsolute(reportedFile) || !pathApi.isAbsolute(root)) continue;
    const file = pathApi.resolve(reportedFile);
    const relative = pathApi.relative(pathApi.resolve(root), file);
    if (relative === '..' || relative.startsWith(`..${pathApi.sep}`) || pathApi.isAbsolute(relative)) continue;
    const lineNo = Number(match[2]), column = Number(match[3]);
    const key = `${file}:${lineNo}:${column}`;
    if (!found.has(key)) found.set(key, { file, line: lineNo, column, kind, message: sanitizerMessage(kind, line, match[4]) });
  }
  return [...found.values()].slice(0, 50);
}

function sanitizerMessage(kind, sourceLine, detail) {
  const label = kind.replaceAll('-', ' ');
  return detail || `Sanitizer reported ${label} at this source location. ${sourceLine.trim()}`;
}

module.exports = { splitArgs, quoteMiArgument, hasMainDefinition, parseSanitizerFindings };
