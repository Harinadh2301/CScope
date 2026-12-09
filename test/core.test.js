const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { splitArgs, quoteMiArgument, hasMainDefinition, parseSanitizerFindings } = require('../src/core');

test('parses quoted and unquoted program arguments', () => {
  assert.deepEqual(splitArgs('alpha "two words" \'three words\''), ['alpha', 'two words', 'three words']);
});

test('quotes GDB/MI file arguments with Windows separators and spaces', () => {
  assert.equal(quoteMiArgument('C:\\Users\\Jane Doe\\a"b.exe'), '"C:\\\\Users\\\\Jane Doe\\\\a\\"b.exe"');
});

test('detects a main definition while ignoring comments and strings', () => {
  assert.equal(hasMainDefinition('/* int main(void) {} */\nconst char *s = "main() {";\nint main(int argc, char **argv) { return 0; }'), true);
  assert.equal(hasMainDefinition('// int main() {}\nint helper(void) { return 1; }'), false);
});

test('maps AddressSanitizer reports under the workspace root', () => {
  const root = path.resolve('workspace');
  const file = path.join(root, 'src', 'main.c');
  const findings = parseSanitizerFindings(`ERROR: AddressSanitizer: heap-use-after-free\n    #0 0x123 in main ${file}:18:7`, root);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].kind, 'heap-use-after-free');
  assert.equal(findings[0].line, 18);
  assert.equal(findings[0].column, 7);
});

test('maps UBSan reports and ignores files outside the workspace', () => {
  const root = path.resolve('workspace');
  const inside = path.join(root, 'math.c');
  const outside = path.resolve('other', 'external.c');
  const findings = parseSanitizerFindings(`${inside}:4:9: runtime error: signed integer overflow\n${outside}:1:2: runtime error: signed integer overflow`, root);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].kind, 'undefined-behavior');
});

test('maps Windows sanitizer paths when running on a non-Windows host', () => {
  const root = 'C:\\Users\\Jane Doe\\project';
  const inside = 'C:\\Users\\Jane Doe\\project\\src\\main.c';
  const outside = 'C:\\Users\\Jane Doe\\project-copy\\other.c';
  const findings = parseSanitizerFindings(
    `ERROR: AddressSanitizer: heap-buffer-overflow\n    #0 0x123 in main ${inside}:18:7\n    #1 0x456 in helper ${outside}:2:1`,
    root
  );
  assert.equal(findings.length, 1);
  assert.equal(findings[0].file, inside);
  assert.equal(findings[0].line, 18);
  assert.equal(findings[0].column, 7);
});
