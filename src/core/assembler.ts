import {
  ADDR_MASK,
  MRI_BY_NAME,
  NON_MRI_BY_NAME,
  PSEUDO_INSTRUCTIONS,
  WORD_MASK,
  bin16,
  disassembleWord,
  hex,
} from './isa.js';
import type {
  AssembleOptions,
  AssembledWord,
  AssemblyDiagnostic,
  AssemblyResult,
  InputMode,
  ResolvedMode,
} from './types.js';

interface StrippedLine {
  lineNo: number;
  raw: string;
  code: string;
  comment?: string;
}

function stripComment(raw: string): { code: string; comment?: string } {
  // Mano textbook uses `/` for comments; also accept `;` for convenience.
  let idx = -1;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '/' || raw[i] === ';') {
      idx = i;
      break;
    }
  }
  if (idx === -1) return { code: raw.trim() };
  const code = raw.slice(0, idx).trim();
  const comment = raw.slice(idx + 1).replace(/^\//, '').trim();
  return { code, comment: comment || undefined };
}

function preprocess(source: string): StrippedLine[] {
  const lines = source.split(/\r?\n/);
  const result: StrippedLine[] = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const { code, comment } = stripComment(raw);
    result.push({ lineNo: i + 1, raw, code, comment });
  }
  return result;
}

function isHexAddrToken(tok: string): boolean {
  const clean = tok.endsWith(':') ? tok.slice(0, -1) : tok;
  return /^[0-9A-Fa-f]{1,3}$/.test(clean);
}

function parseHexAddr(tok: string): number | null {
  const clean = tok.endsWith(':') ? tok.slice(0, -1) : tok;
  if (!/^[0-9A-Fa-f]{1,3}$/.test(clean)) return null;
  const val = parseInt(clean, 16);
  return val >= 0 && val <= ADDR_MASK ? val : null;
}

function parseHexWord(tok: string): number | null {
  if (!/^[+-]?[0-9A-Fa-f]{1,4}$/.test(tok)) return null;
  const val = parseInt(tok, 16);
  if (Number.isNaN(val)) return null;
  return val & WORD_MASK;
}

function parseExactHex4(tok: string): number | null {
  if (!/^[0-9A-Fa-f]{4}$/.test(tok)) return null;
  return parseInt(tok, 16) & WORD_MASK;
}

function parseDecWord(tok: string): number | null {
  if (!/^[+-]?\d+$/.test(tok)) return null;
  const val = parseInt(tok, 10);
  if (val < -32768 || val > 65535) return null;
  return val & WORD_MASK;
}

function isBinaryWordStr(s: string): boolean {
  const compact = s.replace(/[\s_]+/g, '');
  return /^[01]{16}$/.test(compact);
}

/**
 * Automatically detect which of the 4 CEG2136 levels of representation a source file uses.
 */
export function detectMode(source: string): ResolvedMode {
  const lines = preprocess(source).filter((l) => l.code.length > 0);
  if (lines.length === 0) return 'asm';

  let binLines = 0;
  let hexLines = 0;
  let symAddrLines = 0;
  let asmLines = 0;

  for (const l of lines) {
    const upper = l.code.toUpperCase();
    if (upper === 'END' || upper.startsWith('ORG ')) continue;

    // Label present -> definitely asm
    if (l.code.includes(',')) {
      asmLines += 3;
      continue;
    }

    const tokens = l.code.split(/\s+/);
    const first = tokens[0].toUpperCase();

    // Check binary: either `0010 0000 0000 0100` or `000 0010 0000 0000 0100`
    if (isBinaryWordStr(l.code)) {
      binLines++;
      continue;
    }
    if (tokens.length >= 2 && isHexAddrToken(tokens[0]) && isBinaryWordStr(tokens.slice(1).join(''))) {
      binLines++;
      continue;
    }

    // Check hex: `000 2004` or `000: 2004` or bare `2004`
    if (tokens.length === 2 && isHexAddrToken(tokens[0]) && parseExactHex4(tokens[1]) !== null) {
      hexLines++;
      continue;
    }
    if (tokens.length === 1 && parseExactHex4(tokens[0]) !== null && !MRI_BY_NAME.has(first) && !NON_MRI_BY_NAME.has(first)) {
      hexLines++;
      continue;
    }

    // Check symbolic with explicit address prefix: `010 CLA`, `011 ADD 016`, `011 ADD 016 I`
    if (tokens.length >= 2 && isHexAddrToken(tokens[0])) {
      const second = tokens[1].toUpperCase();
      if (MRI_BY_NAME.has(second) || NON_MRI_BY_NAME.has(second) || second === 'DEC' || second === 'HEX') {
        symAddrLines += 2;
        continue;
      }
    }

    if (MRI_BY_NAME.has(first) || NON_MRI_BY_NAME.has(first) || PSEUDO_INSTRUCTIONS.has(first)) {
      asmLines++;
      continue;
    }
  }

  if (binLines > 0 && binLines >= hexLines && binLines >= symAddrLines && binLines >= asmLines) {
    return 'bin';
  }
  if (hexLines > 0 && hexLines > symAddrLines && hexLines > asmLines) {
    return 'hex';
  }
  if (symAddrLines > 0 && symAddrLines >= asmLines) {
    return 'symbolic';
  }
  return 'asm';
}

function assembleBin(lines: StrippedLine[], defaultOrigin: number): AssemblyResult {
  const diagnostics: AssemblyDiagnostic[] = [];
  const words: AssembledWord[] = [];
  const memory = new Map<number, number>();
  const symbols = new Map<string, number>();

  let lc = defaultOrigin & ADDR_MASK;
  let entryPoint: number | null = null;

  for (const line of lines) {
    if (!line.code) continue;
    const tokens = line.code.split(/\s+/);
    const firstUpper = tokens[0].toUpperCase();

    if (firstUpper === 'END') break;
    if (firstUpper === 'ORG') {
      if (tokens.length !== 2) {
        diagnostics.push({ line: line.lineNo, severity: 'error', message: 'ORG requires a 1-3 digit hex address', source: line.raw });
        continue;
      }
      const addr = parseHexAddr(tokens[1]);
      if (addr === null) {
        diagnostics.push({ line: line.lineNo, severity: 'error', message: `Invalid ORG address "${tokens[1]}"`, source: line.raw });
        continue;
      }
      lc = addr;
      if (entryPoint === null) entryPoint = lc;
      continue;
    }

    let addr = lc;
    let binStr = '';

    if (isBinaryWordStr(line.code)) {
      binStr = line.code.replace(/[\s_]+/g, '');
    } else if (tokens.length >= 2 && isHexAddrToken(tokens[0]) && isBinaryWordStr(tokens.slice(1).join(''))) {
      addr = parseHexAddr(tokens[0])!;
      binStr = tokens.slice(1).join('').replace(/[\s_]+/g, '');
      lc = addr;
    } else {
      diagnostics.push({
        line: line.lineNo,
        severity: 'error',
        message: `Expected 16-bit binary word (optionally prefixed with hex address), got "${line.code}"`,
        source: line.raw,
      });
      continue;
    }

    const word = parseInt(binStr, 2) & WORD_MASK;
    if (entryPoint === null) entryPoint = addr;
    memory.set(addr, word);
    words.push({
      address: addr,
      word,
      line: line.lineNo,
      source: line.raw,
      comment: line.comment,
      kind: 'instruction',
    });
    lc = (addr + 1) & ADDR_MASK;
  }

  return {
    ok: !diagnostics.some((d) => d.severity === 'error'),
    mode: 'bin',
    words,
    memory,
    symbols,
    entryPoint: entryPoint ?? defaultOrigin,
    diagnostics,
  };
}

function assembleHex(lines: StrippedLine[], defaultOrigin: number): AssemblyResult {
  const diagnostics: AssemblyDiagnostic[] = [];
  const words: AssembledWord[] = [];
  const memory = new Map<number, number>();
  const symbols = new Map<string, number>();

  let lc = defaultOrigin & ADDR_MASK;
  let entryPoint: number | null = null;

  for (const line of lines) {
    if (!line.code) continue;
    const tokens = line.code.split(/\s+/);
    const firstUpper = tokens[0].toUpperCase();

    if (firstUpper === 'END') break;
    if (firstUpper === 'ORG') {
      if (tokens.length !== 2) {
        diagnostics.push({ line: line.lineNo, severity: 'error', message: 'ORG requires a 1-3 digit hex address', source: line.raw });
        continue;
      }
      const addr = parseHexAddr(tokens[1]);
      if (addr === null) {
        diagnostics.push({ line: line.lineNo, severity: 'error', message: `Invalid ORG address "${tokens[1]}"`, source: line.raw });
        continue;
      }
      lc = addr;
      if (entryPoint === null) entryPoint = lc;
      continue;
    }

    let addr = lc;
    let word: number | null = null;

    if (tokens.length === 1) {
      word = parseHexWord(tokens[0]);
    } else if (tokens.length === 2 && isHexAddrToken(tokens[0])) {
      addr = parseHexAddr(tokens[0])!;
      word = parseHexWord(tokens[1]);
      lc = addr;
    }

    if (word === null) {
      diagnostics.push({
        line: line.lineNo,
        severity: 'error',
        message: `Expected "[addr] <4-hex-word>", got "${line.code}"`,
        source: line.raw,
      });
      continue;
    }

    if (entryPoint === null) entryPoint = addr;
    memory.set(addr, word);
    words.push({
      address: addr,
      word,
      line: line.lineNo,
      source: line.raw,
      comment: line.comment,
      kind: 'instruction',
    });
    lc = (addr + 1) & ADDR_MASK;
  }

  return {
    ok: !diagnostics.some((d) => d.severity === 'error'),
    mode: 'hex',
    words,
    memory,
    symbols,
    entryPoint: entryPoint ?? defaultOrigin,
    diagnostics,
  };
}

function assembleSymbolic(lines: StrippedLine[], defaultOrigin: number): AssemblyResult {
  const diagnostics: AssemblyDiagnostic[] = [];
  const words: AssembledWord[] = [];
  const memory = new Map<number, number>();
  const symbols = new Map<string, number>();

  let lc = defaultOrigin & ADDR_MASK;
  let entryPoint: number | null = null;

  for (const line of lines) {
    if (!line.code) continue;
    const tokens = line.code.split(/\s+/);
    const firstUpper = tokens[0].toUpperCase();

    if (firstUpper === 'END') break;
    if (firstUpper === 'ORG') {
      if (tokens.length !== 2) {
        diagnostics.push({ line: line.lineNo, severity: 'error', message: 'ORG requires a 1-3 digit hex address', source: line.raw });
        continue;
      }
      const addr = parseHexAddr(tokens[1]);
      if (addr === null) {
        diagnostics.push({ line: line.lineNo, severity: 'error', message: `Invalid ORG address "${tokens[1]}"`, source: line.raw });
        continue;
      }
      lc = addr;
      if (entryPoint === null) entryPoint = lc;
      continue;
    }

    let addr = lc;
    let bodyTokens = tokens;

    // Optional explicit address prefix (e.g. `010 CLA`, `011 ADD 016`, `016 C1A5`)
    if (
      tokens.length >= 2 &&
      isHexAddrToken(tokens[0]) &&
      !MRI_BY_NAME.has(firstUpper) &&
      !NON_MRI_BY_NAME.has(firstUpper) &&
      !PSEUDO_INSTRUCTIONS.has(firstUpper)
    ) {
      addr = parseHexAddr(tokens[0])!;
      lc = addr;
      bodyTokens = tokens.slice(1);
    }

    const op = bodyTokens[0].toUpperCase();
    let word: number | null = null;
    let kind: 'instruction' | 'data' = 'instruction';

    if (MRI_BY_NAME.has(op)) {
      const mri = MRI_BY_NAME.get(op)!;
      if (bodyTokens.length < 2 || bodyTokens.length > 3) {
        diagnostics.push({ line: line.lineNo, severity: 'error', message: `${op} requires a hex address and optional I`, source: line.raw });
        continue;
      }
      const targetAddr = parseHexAddr(bodyTokens[1]);
      if (targetAddr === null) {
        diagnostics.push({
          line: line.lineNo,
          severity: 'error',
          message: `Symbolic mode expects numeric hex address (000-FFF), got "${bodyTokens[1]}"`,
          source: line.raw,
        });
        continue;
      }
      let indirect = 0;
      if (bodyTokens.length === 3) {
        if (bodyTokens[2].toUpperCase() !== 'I') {
          diagnostics.push({ line: line.lineNo, severity: 'error', message: `Expected "I" for indirect addressing, got "${bodyTokens[2]}"`, source: line.raw });
          continue;
        }
        indirect = 1;
      }
      word = ((indirect << 15) | (mri.opcode << 12) | targetAddr) & WORD_MASK;
    } else if (NON_MRI_BY_NAME.has(op)) {
      if (bodyTokens.length !== 1) {
        diagnostics.push({ line: line.lineNo, severity: 'error', message: `${op} takes no operands`, source: line.raw });
        continue;
      }
      word = NON_MRI_BY_NAME.get(op)!.code;
    } else if (op === 'DEC') {
      if (bodyTokens.length !== 2) {
        diagnostics.push({ line: line.lineNo, severity: 'error', message: 'DEC requires a signed decimal integer', source: line.raw });
        continue;
      }
      word = parseDecWord(bodyTokens[1]);
      kind = 'data';
      if (word === null) {
        diagnostics.push({ line: line.lineNo, severity: 'error', message: `Invalid DEC operand "${bodyTokens[1]}"`, source: line.raw });
        continue;
      }
    } else if (op === 'HEX') {
      if (bodyTokens.length !== 2) {
        diagnostics.push({ line: line.lineNo, severity: 'error', message: 'HEX requires a 1-4 digit hex value', source: line.raw });
        continue;
      }
      word = parseHexWord(bodyTokens[1]);
      kind = 'data';
      if (word === null) {
        diagnostics.push({ line: line.lineNo, severity: 'error', message: `Invalid HEX operand "${bodyTokens[1]}"`, source: line.raw });
        continue;
      }
    } else if (bodyTokens.length === 1 && parseHexWord(bodyTokens[0]) !== null) {
      // Raw data word like `016 C1A5` in Tutorial 10
      word = parseHexWord(bodyTokens[0])!;
      kind = 'data';
    } else {
      diagnostics.push({ line: line.lineNo, severity: 'error', message: `Unknown instruction or word "${bodyTokens.join(' ')}"`, source: line.raw });
      continue;
    }

    if (entryPoint === null) entryPoint = addr;
    memory.set(addr, word);
    words.push({
      address: addr,
      word,
      line: line.lineNo,
      source: line.raw,
      comment: line.comment,
      kind,
    });
    lc = (addr + 1) & ADDR_MASK;
  }

  return {
    ok: !diagnostics.some((d) => d.severity === 'error'),
    mode: 'symbolic',
    words,
    memory,
    symbols,
    entryPoint: entryPoint ?? defaultOrigin,
    diagnostics,
  };
}

interface ParsedAsmLine {
  lineNo: number;
  raw: string;
  comment?: string;
  label?: string;
  tokens: string[];
  address: number;
}

/**
 * Classic Mano Chapter 6 Two-Pass Assembler.
 * Pass 1: Build Address Symbol Table (LC starts at defaultOrigin, updated by ORG, incremented per instruction/data).
 * Pass 2: Translate pseudo-instructions, MRIs (resolving symbols or hex addresses), and non-MRIs into 16-bit words.
 */
function assembleAsm(lines: StrippedLine[], defaultOrigin: number, strictLabels: boolean): AssemblyResult {
  const diagnostics: AssemblyDiagnostic[] = [];
  const symbols = new Map<string, number>();
  const parsed: ParsedAsmLine[] = [];

  // --- PASS 1: Location Counter & Address Symbol Table ---
  let lc = defaultOrigin & ADDR_MASK;
  let entryPoint: number | null = null;
  let sawEnd = false;

  for (const line of lines) {
    if (!line.code) continue;

    let label: string | undefined;
    let rest = line.code;

    const commaIdx = rest.indexOf(',');
    if (commaIdx !== -1) {
      label = rest.slice(0, commaIdx).trim();
      rest = rest.slice(commaIdx + 1).trim();

      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(label)) {
        diagnostics.push({
          line: line.lineNo,
          severity: 'error',
          message: `Invalid label "${label}" (must start with a letter)`,
          source: line.raw,
        });
      } else {
        const key = label.toUpperCase();
        if (strictLabels && !/^[A-Za-z][A-Za-z0-9]{0,2}$/.test(label)) {
          diagnostics.push({
            line: line.lineNo,
            severity: 'warning',
            message: `Label "${label}" exceeds Mano textbook 3-character rule (1 letter + 0–2 alphanumeric)`,
            source: line.raw,
          });
        }
        if (symbols.has(key)) {
          diagnostics.push({
            line: line.lineNo,
            severity: 'error',
            message: `Duplicate label "${label}"`,
            source: line.raw,
          });
        } else {
          symbols.set(key, lc);
        }
      }
    }

    if (!rest) {
      // Label on its own line binds to current LC (does not increment LC)
      continue;
    }

    const tokens = rest.split(/\s+/);
    const op = tokens[0].toUpperCase();

    if (op === 'ORG') {
      if (tokens.length !== 2) {
        diagnostics.push({ line: line.lineNo, severity: 'error', message: 'ORG requires a 1-3 digit hex address', source: line.raw });
        continue;
      }
      const addr = parseHexAddr(tokens[1]);
      if (addr === null) {
        diagnostics.push({ line: line.lineNo, severity: 'error', message: `Invalid ORG address "${tokens[1]}"`, source: line.raw });
        continue;
      }
      lc = addr;
      if (entryPoint === null) entryPoint = lc;
      continue;
    }

    if (op === 'END') {
      sawEnd = true;
      break;
    }

    if (entryPoint === null) entryPoint = lc;
    parsed.push({
      lineNo: line.lineNo,
      raw: line.raw,
      comment: line.comment,
      label,
      tokens,
      address: lc,
    });
    lc = (lc + 1) & ADDR_MASK;
  }

  if (!sawEnd && parsed.length > 0 && strictLabels) {
    diagnostics.push({
      line: lines.length,
      severity: 'warning',
      message: 'Missing END pseudo-instruction',
    });
  }

  // --- PASS 2: Code Generation ---
  const words: AssembledWord[] = [];
  const memory = new Map<number, number>();

  for (const item of parsed) {
    const op = item.tokens[0].toUpperCase();
    let word: number | null = null;
    let kind: 'instruction' | 'data' = 'instruction';

    if (op === 'DEC') {
      if (item.tokens.length !== 2) {
        diagnostics.push({ line: item.lineNo, severity: 'error', message: 'DEC requires a signed decimal integer', source: item.raw });
        continue;
      }
      word = parseDecWord(item.tokens[1]);
      kind = 'data';
      if (word === null) {
        diagnostics.push({
          line: item.lineNo,
          severity: 'error',
          message: `Invalid DEC operand "${item.tokens[1]}" (must be -32768..65535)`,
          source: item.raw,
        });
        continue;
      }
    } else if (op === 'HEX') {
      if (item.tokens.length !== 2) {
        diagnostics.push({ line: item.lineNo, severity: 'error', message: 'HEX requires a 1-4 digit hex value', source: item.raw });
        continue;
      }
      word = parseHexWord(item.tokens[1]);
      kind = 'data';
      if (word === null) {
        diagnostics.push({ line: item.lineNo, severity: 'error', message: `Invalid HEX operand "${item.tokens[1]}"`, source: item.raw });
        continue;
      }
    } else if (MRI_BY_NAME.has(op)) {
      const mri = MRI_BY_NAME.get(op)!;
      if (item.tokens.length < 2 || item.tokens.length > 3) {
        diagnostics.push({
          line: item.lineNo,
          severity: 'error',
          message: `${op} requires an address/label and optional "I"`,
          source: item.raw,
        });
        continue;
      }

      const targetTok = item.tokens[1];
      const targetUpper = targetTok.toUpperCase();
      let targetAddr: number | null = null;

      if (symbols.has(targetUpper)) {
        targetAddr = symbols.get(targetUpper)!;
      } else if (parseHexAddr(targetTok) !== null) {
        targetAddr = parseHexAddr(targetTok)!;
      } else {
        diagnostics.push({
          line: item.lineNo,
          severity: 'error',
          message: `Undefined symbol "${targetTok}"`,
          source: item.raw,
        });
        continue;
      }

      let indirect = 0;
      if (item.tokens.length === 3) {
        if (item.tokens[2].toUpperCase() !== 'I') {
          diagnostics.push({
            line: item.lineNo,
            severity: 'error',
            message: `Expected "I" for indirect addressing, got "${item.tokens[2]}"`,
            source: item.raw,
          });
          continue;
        }
        indirect = 1;
      }

      word = ((indirect << 15) | (mri.opcode << 12) | targetAddr) & WORD_MASK;
    } else if (NON_MRI_BY_NAME.has(op)) {
      if (item.tokens.length !== 1) {
        diagnostics.push({ line: item.lineNo, severity: 'error', message: `${op} takes no operands`, source: item.raw });
        continue;
      }
      word = NON_MRI_BY_NAME.get(op)!.code;
    } else {
      diagnostics.push({
        line: item.lineNo,
        severity: 'error',
        message: `Invalid instruction or pseudo-instruction "${item.tokens[0]}"`,
        source: item.raw,
      });
      continue;
    }

    memory.set(item.address, word);
    words.push({
      address: item.address,
      word,
      line: item.lineNo,
      source: item.raw,
      label: item.label,
      comment: item.comment,
      kind,
    });
  }

  return {
    ok: !diagnostics.some((d) => d.severity === 'error'),
    mode: 'asm',
    words,
    memory,
    symbols,
    entryPoint: entryPoint ?? defaultOrigin,
    diagnostics,
  };
}

/**
 * Assemble / compile Mano source code at any of the 4 CEG2136 levels:
 * - `asm`: Full symbolic assembly (Table 6.5)
 * - `symbolic`: Address + symbolic opcode with numeric hex addresses (Table 6.4)
 * - `hex`: Hexadecimal machine code (Table 6.3)
 * - `bin`: 16-bit binary machine code (Table 6.2)
 * - `auto`: Automatically detect the level
 */
export function assemble(source: string, options: AssembleOptions = {}): AssemblyResult {
  const defaultOrigin = options.defaultOrigin ?? 0;
  const requestedMode: InputMode = options.mode ?? 'auto';
  const mode: ResolvedMode = requestedMode === 'auto' ? detectMode(source) : requestedMode;
  const lines = preprocess(source);

  switch (mode) {
    case 'bin':
      return assembleBin(lines, defaultOrigin);
    case 'hex':
      return assembleHex(lines, defaultOrigin);
    case 'symbolic':
      return assembleSymbolic(lines, defaultOrigin);
    case 'asm':
      return assembleAsm(lines, defaultOrigin, options.strictLabels ?? false);
  }
}

/**
 * Convert an assembled program into another CEG2136 level (or Quartus .mif).
 */
export function convertProgram(
  result: AssemblyResult,
  target: ResolvedMode | 'mif'
): string {
  const sorted = [...result.words].sort((a, b) => a.address - b.address);
  const symByAddr = new Map<number, string>();
  for (const [name, addr] of result.symbols.entries()) {
    if (!symByAddr.has(addr)) symByAddr.set(addr, name);
  }

  if (target === 'mif') {
    const out: string[] = [
      'WIDTH=16;',
      'DEPTH=4096;',
      'ADDRESS_RADIX=HEX;',
      'DATA_RADIX=HEX;',
      'CONTENT BEGIN',
    ];
    for (const w of sorted) {
      const dis = w.kind === 'data' ? `HEX ${hex(w.word, 4)}` : disassembleWord(w.word, symByAddr);
      out.push(`  ${hex(w.address, 3)} : ${hex(w.word, 4)}; -- ${dis}`);
    }
    out.push('END;');
    return out.join('\n');
  }

  if (target === 'bin') {
    return sorted.map((w) => `${hex(w.address, 3)} ${bin16(w.word)}`).join('\n');
  }

  if (target === 'hex') {
    return sorted.map((w) => `${hex(w.address, 3)} ${hex(w.word, 4)}`).join('\n');
  }

  if (target === 'symbolic') {
    return sorted
      .map((w) => {
        const body = w.kind === 'data' ? hex(w.word, 4) : disassembleWord(w.word);
        return `${hex(w.address, 3)} ${body}`;
      })
      .join('\n');
  }

  // target === 'asm'
  const out: string[] = [];
  let expectedLc: number | null = null;
  for (const w of sorted) {
    if (expectedLc === null || w.address !== expectedLc) {
      out.push(`        ORG ${hex(w.address, 3)}`);
    }
    const lbl = symByAddr.get(w.address);
    const prefix = lbl ? `${lbl},`.padEnd(8, ' ') : '        ';
    const body = w.kind === 'data' ? `HEX ${hex(w.word, 4)}` : disassembleWord(w.word, symByAddr);
    out.push(`${prefix}${body}`);
    expectedLc = (w.address + 1) & ADDR_MASK;
  }
  out.push('        END');
  return out.join('\n');
}

/**
 * Render a side-by-side Table 6.2 / 6.3 / 6.4 / 6.5 listing.
 */
export function formatListing(result: AssemblyResult): string {
  const symByAddr = new Map<number, string>();
  for (const [name, addr] of result.symbols.entries()) {
    if (!symByAddr.has(addr)) symByAddr.set(addr, name);
  }
  const header = 'ADDR  HEX   BINARY               SYMBOLIC       LABEL / SOURCE';
  const sep = '----  ----  -------------------  -------------  ------------------------';
  const rows = [...result.words]
    .sort((a, b) => a.address - b.address)
    .map((w) => {
      const dis = w.kind === 'data' ? `HEX ${hex(w.word, 4)}` : disassembleWord(w.word);
      return `${hex(w.address, 3)}   ${hex(w.word, 4)}  ${bin16(w.word)}  ${dis.padEnd(13, ' ')}  ${w.source.trim()}`;
    });
  return [header, sep, ...rows].join('\n');
}
