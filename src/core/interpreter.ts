import { assemble } from './assembler.js';
import { ManoCpu } from './cpu.js';
import { ADDR_MASK, WORD_MASK, bin16, disassembleWord, hex, toSigned16 } from './isa.js';
import type { RegistersState, TickTrace } from './types.js';

const REG_NAMES = new Set(['AR', 'PC', 'DR', 'AC', 'IR', 'TR', 'INPR', 'OUTR']);
const FLAG_NAMES = new Set(['E', 'I', 'S', 'R', 'IEN', 'FGI', 'FGO']);

export interface InterpreterOutput {
  lines: string[];
  mutatedCpu: boolean;
  error?: boolean;
}

export function formatTickRow(t: TickTrace): string {
  const f = t.after.flags;
  const r = t.after.registers;
  const tickStr = String(t.tick).padStart(3, ' ');
  const cond = t.condition.padEnd(8, ' ');
  const bus = String(t.signals.bus);
  return (
    `#${tickStr} ${cond} | ` +
    `AR=${hex(r.AR, 3)} PC=${hex(r.PC, 3)} IR=${hex(r.IR, 4)} DR=${hex(r.DR, 4)} AC=${hex(r.AC, 4)} | ` +
    `E=${f.E} I=${f.I} S=${f.S} R=${f.R} IEN=${f.IEN} FGI=${f.FGI} FGO=${f.FGO} SC=${f.SC} D${f.D} BUS=${bus} | ` +
    t.rtl
  );
}

/**
 * Execute one interactive interpreter line against a ManoCpu instance.
 * Supports both debugger commands (tick, step, run, regs, mem, set, in, asm, disasm)
 * AND direct Mano instructions (e.g., `CLA`, `INC`, `LDA 004`, `7800`) executed immediately!
 */
export function runInterpreterCommand(cpu: ManoCpu, rawInput: string): InterpreterOutput {
  const trimmed = rawInput.trim();
  if (!trimmed) return { lines: [], mutatedCpu: false };

  const parts = trimmed.split(/\s+/);
  const cmd = parts[0].toLowerCase();

  if (cmd === 'help' || cmd === '?') {
    return {
      mutatedCpu: false,
      lines: [
        'Commands:',
        '  t | tick [n]         Step n clock ticks (default 1) with flags & RTL',
        '  s | step [n]         Step n instructions (default 1)',
        '  run [maxTicks]       Run until HLT (S=0)',
        '  reset                Reset CPU & reload current program',
        '  regs | state         Print registers & flags',
        '  flags [n]            Print last n ticks of flags table (default 10)',
        '  mem <addr> [count]   Inspect memory starting at hex addr (default count 8)',
        '  set <target> <val>   Set register/flag/hex-addr (e.g. set AC 1234, set E 1, set 010 7800)',
        '  in <hex|\'c\'>         Send byte to INPR and set FGI=1 (e.g. in 41 or in \'A\')',
        '  fgo <0|1>            Set FGO output ready flag',
        '  asm <instr>          Encode a single instruction to hex + binary',
        '  disasm <hex>         Decode a 16-bit hex word to symbolic Mano',
        '  <instruction>        Execute a Mano instruction immediately (e.g. CLA, INC, ADD 016)',
      ],
    };
  }

  if (cmd === 'regs' || cmd === 'state') {
    const snap = cpu.getSnapshot();
    const acSigned = toSigned16(snap.registers.AC);
    return {
      mutatedCpu: false,
      lines: [
        cpu.formatState(),
        `AC(dec)=${acSigned}  tick=${snap.tick}  instr=${snap.instructionCount}  halted=${cpu.isHalted()}`,
      ],
    };
  }

  if (cmd === 'reset') {
    cpu.reset();
    return {
      mutatedCpu: true,
      lines: ['CPU reset.', cpu.formatState()],
    };
  }

  if (cmd === 't' || cmd === 'tick') {
    const count = parts[1] ? Math.max(1, parseInt(parts[1], 10) || 1) : 1;
    const lines: string[] = [];
    for (let i = 0; i < count; i++) {
      const trace = cpu.stepTick();
      if (!trace) {
        lines.push('CPU halted (S = 0).');
        break;
      }
      lines.push(formatTickRow(trace));
    }
    return { lines, mutatedCpu: true };
  }

  if (cmd === 's' || cmd === 'step') {
    const count = parts[1] ? Math.max(1, parseInt(parts[1], 10) || 1) : 1;
    const lines: string[] = [];
    for (let i = 0; i < count; i++) {
      const traces = cpu.stepInstruction();
      if (traces.length === 0) {
        lines.push('CPU halted (S = 0).');
        break;
      }
      for (const tr of traces) {
        lines.push(formatTickRow(tr));
      }
    }
    return { lines, mutatedCpu: true };
  }

  if (cmd === 'run') {
    const maxTicks = parts[1] ? Math.max(1, parseInt(parts[1], 10) || 10000) : 10000;
    const res = cpu.run(maxTicks);
    return {
      mutatedCpu: true,
      lines: [
        res.halted
          ? `Halted after ${res.ticksExecuted} ticks.`
          : `Stopped after ${res.ticksExecuted} ticks (limit ${maxTicks} reached; still running).`,
        cpu.formatState(),
      ],
    };
  }

  if (cmd === 'flags') {
    const n = parts[1] ? Math.max(1, parseInt(parts[1], 10) || 10) : 10;
    const recent = cpu.trace.slice(-n);
    if (recent.length === 0) {
      return { lines: ['No ticks executed yet.'], mutatedCpu: false };
    }
    return {
      mutatedCpu: false,
      lines: recent.map(formatTickRow),
    };
  }

  if (cmd === 'mem' || cmd === 'm') {
    if (!parts[1]) {
      return { lines: ['Usage: mem <hexAddr> [count]'], mutatedCpu: false, error: true };
    }
    const start = parseInt(parts[1], 16);
    if (Number.isNaN(start) || start < 0 || start > ADDR_MASK) {
      return { lines: [`Invalid hex address "${parts[1]}"`], mutatedCpu: false, error: true };
    }
    const count = parts[2] ? Math.min(64, Math.max(1, parseInt(parts[2], 10) || 8)) : 8;
    const lines: string[] = ['ADDR  HEX   BINARY               SIGNED  SYMBOLIC'];
    for (let i = 0; i < count; i++) {
      const a = (start + i) & ADDR_MASK;
      const w = cpu.getMemory(a);
      const sym = cpu.getSymbolForAddress(a);
      const symTag = sym ? ` [${sym}]` : '';
      lines.push(
        `${hex(a, 3)}   ${hex(w, 4)}  ${bin16(w)}  ${String(toSigned16(w)).padStart(6, ' ')}  ${disassembleWord(w)}${symTag}`
      );
    }
    return { lines, mutatedCpu: false };
  }

  if (cmd === 'set') {
    if (parts.length < 3) {
      return { lines: ['Usage: set <REG|FLAG|hexAddr> <hexVal>'], mutatedCpu: false, error: true };
    }
    const target = parts[1].toUpperCase();
    const val = parseInt(parts[2], 16);
    if (Number.isNaN(val)) {
      return { lines: [`Invalid hex value "${parts[2]}"`], mutatedCpu: false, error: true };
    }
    if (REG_NAMES.has(target)) {
      cpu.setRegister(target as keyof RegistersState, val);
      return { lines: [`${target} ← ${hex(val, target === 'AR' || target === 'PC' ? 3 : target === 'INPR' || target === 'OUTR' ? 2 : 4)}`, cpu.formatState()], mutatedCpu: true };
    }
    if (FLAG_NAMES.has(target)) {
      const bit = val ? 1 : 0;
      cpu.setFlag(target as 'E' | 'I' | 'S' | 'R' | 'IEN' | 'FGI' | 'FGO', bit);
      return { lines: [`${target} ← ${bit}`, cpu.formatState()], mutatedCpu: true };
    }
    if (/^[0-9A-F]{1,3}$/.test(target)) {
      const addr = parseInt(target, 16) & ADDR_MASK;
      cpu.setMemory(addr, val & WORD_MASK);
      return { lines: [`M[${hex(addr, 3)}] ← ${hex(val, 4)}`], mutatedCpu: true };
    }
    return { lines: [`Unknown target "${parts[1]}"`], mutatedCpu: false, error: true };
  }

  if (cmd === 'in') {
    if (!parts[1]) {
      return { lines: ["Usage: in <hexByte | 'A'>"], mutatedCpu: false, error: true };
    }
    const arg = parts[1];
    let byteVal: number;
    if (arg.length === 3 && arg.startsWith("'") && arg.endsWith("'")) {
      byteVal = arg.charCodeAt(1) & 0xff;
    } else {
      byteVal = parseInt(arg, 16);
      if (Number.isNaN(byteVal)) {
        return { lines: [`Invalid input byte "${arg}"`], mutatedCpu: false, error: true };
      }
    }
    cpu.sendInput(byteVal);
    return {
      mutatedCpu: true,
      lines: [`Input ${hex(byteVal, 2)} ('${byteVal >= 32 && byteVal < 127 ? String.fromCharCode(byteVal) : '.'}') -> INPR, FGI=1`],
    };
  }

  if (cmd === 'fgo') {
    const bit = parts[1] === '0' ? 0 : 1;
    cpu.setOutputReady(bit === 1);
    return { mutatedCpu: true, lines: [`FGO ← ${bit}`] };
  }

  if (cmd === 'disasm' || cmd === 'decode') {
    if (!parts[1]) return { lines: ['Usage: disasm <4-digit-hex>'], mutatedCpu: false, error: true };
    const w = parseInt(parts[1], 16);
    if (Number.isNaN(w)) return { lines: [`Invalid hex "${parts[1]}"`], mutatedCpu: false, error: true };
    const masked = w & WORD_MASK;
    const iBit = (masked >>> 15) & 1;
    const op = (masked >>> 12) & 0x7;
    const addr = masked & ADDR_MASK;
    return {
      mutatedCpu: false,
      lines: [
        `HEX ${hex(masked, 4)}  BIN ${bin16(masked)}`,
        `I=${iBit}  D${op} (opcode ${op.toString(2).padStart(3, '0')})  ADDR=${hex(addr, 3)}  =>  ${disassembleWord(masked)}`,
      ],
    };
  }

  if (cmd === 'asm' || cmd === 'encode') {
    const expr = trimmed.slice(parts[0].length).trim();
    if (!expr) return { lines: ['Usage: asm <instruction>'], mutatedCpu: false, error: true };
    // Build symbol-prefixed snippet if CPU has symbols
    const symLines: string[] = [];
    for (const [name, addr] of cpu.getSymbols().entries()) {
      symLines.push(`ORG ${hex(addr, 3)}`);
      symLines.push(`${name}, HEX 0`);
    }
    const src = [...symLines, 'ORG 0', expr, 'END'].join('\n');
    const res = assemble(src, { mode: 'asm' });
    if (!res.ok) {
      return { lines: res.diagnostics.map((d) => `Error: ${d.message}`), mutatedCpu: false, error: true };
    }
    const w = res.words[res.words.length - 1];
    return {
      mutatedCpu: false,
      lines: [`${expr.toUpperCase()}  =>  HEX ${hex(w.word, 4)}  |  BIN ${bin16(w.word)}`],
    };
  }

  // Otherwise: try executing the input directly as an immediate Mano instruction!
  // Supports symbolic (`CLA`, `ADD 016`, `ADD X I`), hex (`7800`), or binary (`0111 1000 0000 0000`).
  let immediateWord: number | null = null;
  const compactBin = trimmed.replace(/[\s_]+/g, '');
  if (/^[01]{16}$/.test(compactBin)) {
    immediateWord = parseInt(compactBin, 2) & WORD_MASK;
  } else if (/^[0-9A-Fa-f]{4}$/.test(trimmed)) {
    immediateWord = parseInt(trimmed, 16) & WORD_MASK;
  } else {
    // Try assembling with current CPU symbol table
    const symLines: string[] = [];
    for (const [name, addr] of cpu.getSymbols().entries()) {
      symLines.push(`ORG ${hex(addr, 3)}`);
      symLines.push(`${name}, HEX 0`);
    }
    const src = [...symLines, 'ORG 0', trimmed, 'END'].join('\n');
    const res = assemble(src, { mode: 'asm' });
    if (res.ok && res.words.length > 0) {
      immediateWord = res.words[res.words.length - 1].word;
    }
  }

  if (immediateWord === null) {
    return {
      mutatedCpu: false,
      error: true,
      lines: [`Unknown command or invalid Mano instruction: "${trimmed}". Type "help" for commands.`],
    };
  }

  // Execute the immediate word at a scratch slot (0xFFF) while preserving PC if not branched/skipped
  const scratchAddr = 0xfff;
  const savedMem = cpu.getMemory(scratchAddr);
  const savedPc = cpu.getSnapshot().registers.PC;
  const savedS = cpu.getSnapshot().flags.S;

  cpu.setMemory(scratchAddr, immediateWord);
  cpu.setRegister('PC', scratchAddr);
  cpu.setFlag('S', 1);

  const ticks = cpu.stepInstruction();
  cpu.setMemory(scratchAddr, savedMem);

  // Restore PC if instruction did not branch or skip (i.e. PC merely incremented to 0x000)
  const postPc = cpu.getSnapshot().registers.PC;
  if (postPc === ((scratchAddr + 1) & ADDR_MASK)) {
    cpu.setRegister('PC', savedPc);
  }
  if (savedS === 0 && (immediateWord & WORD_MASK) !== 0x7001) {
    cpu.setFlag('S', 0);
  }

  return {
    mutatedCpu: true,
    lines: [
      `[exec ${hex(immediateWord, 4)} / ${disassembleWord(immediateWord)}]`,
      ...ticks.map(formatTickRow),
    ],
  };
}
