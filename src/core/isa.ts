/**
 * CEG2136 Mano 16-bit Basic Computer Instruction Set Architecture (Table 6 / Table 5-6).
 */

export const MEMORY_SIZE = 4096; // 4096 x 16-bit words (0x000 - 0xFFF)
export const ADDR_MASK = 0x0fff;
export const WORD_MASK = 0xffff;
export const BYTE_MASK = 0x00ff;

export interface MriDef {
  mnemonic: string;
  opcode: number; // 0..6 (3 bits, IR(12..14))
  directHex: number; // 0..6 (high nibble when I=0)
  indirectHex: number; // 8..E (high nibble when I=1)
  description: string;
}

export interface NonMriDef {
  mnemonic: string;
  code: number; // full 16-bit hex code
  kind: 'reg' | 'io';
  bit: number; // B0..B11
  description: string;
}

export const MRI_TABLE: readonly MriDef[] = [
  { mnemonic: 'AND', opcode: 0, directHex: 0x0, indirectHex: 0x8, description: 'AND M to AC' },
  { mnemonic: 'ADD', opcode: 1, directHex: 0x1, indirectHex: 0x9, description: 'Add M to AC, carry to E' },
  { mnemonic: 'LDA', opcode: 2, directHex: 0x2, indirectHex: 0xa, description: 'Load AC from M' },
  { mnemonic: 'STA', opcode: 3, directHex: 0x3, indirectHex: 0xb, description: 'Store AC in M' },
  { mnemonic: 'BUN', opcode: 4, directHex: 0x4, indirectHex: 0xc, description: 'Branch unconditionally to m' },
  { mnemonic: 'BSA', opcode: 5, directHex: 0x5, indirectHex: 0xd, description: 'Save return address in m and branch to m + 1' },
  { mnemonic: 'ISZ', opcode: 6, directHex: 0x6, indirectHex: 0xe, description: 'Increment M and skip if zero' },
] as const;

export const NON_MRI_TABLE: readonly NonMriDef[] = [
  // Register-reference instructions (D7 I' T3 = r, opcode 7xxx)
  { mnemonic: 'CLA', code: 0x7800, kind: 'reg', bit: 11, description: 'Clear AC' },
  { mnemonic: 'CLE', code: 0x7400, kind: 'reg', bit: 10, description: 'Clear E' },
  { mnemonic: 'CMA', code: 0x7200, kind: 'reg', bit: 9, description: 'Complement AC' },
  { mnemonic: 'CME', code: 0x7100, kind: 'reg', bit: 8, description: 'Complement E' },
  { mnemonic: 'CIR', code: 0x7080, kind: 'reg', bit: 7, description: 'Circulate right E and AC' },
  { mnemonic: 'CIL', code: 0x7040, kind: 'reg', bit: 6, description: 'Circulate left E and AC' },
  { mnemonic: 'INC', code: 0x7020, kind: 'reg', bit: 5, description: 'Increment AC' },
  { mnemonic: 'SPA', code: 0x7010, kind: 'reg', bit: 4, description: 'Skip if AC is positive (AC(15)=0)' },
  { mnemonic: 'SNA', code: 0x7008, kind: 'reg', bit: 3, description: 'Skip if AC is negative (AC(15)=1)' },
  { mnemonic: 'SZA', code: 0x7004, kind: 'reg', bit: 2, description: 'Skip if AC is zero' },
  { mnemonic: 'SZE', code: 0x7002, kind: 'reg', bit: 1, description: 'Skip if E is zero' },
  { mnemonic: 'HLT', code: 0x7001, kind: 'reg', bit: 0, description: 'Halt computer (S <- 0)' },
  // Input-output instructions (D7 I T3 = p, opcode Fxxx)
  { mnemonic: 'INP', code: 0xf800, kind: 'io', bit: 11, description: 'Input data to AC(0-7) and clear FGI' },
  { mnemonic: 'OUT', code: 0xf400, kind: 'io', bit: 10, description: 'Output AC(0-7) to OUTR and clear FGO' },
  { mnemonic: 'SKI', code: 0xf200, kind: 'io', bit: 9, description: 'Skip if input flag FGI = 1' },
  { mnemonic: 'SKO', code: 0xf100, kind: 'io', bit: 8, description: 'Skip if output flag FGO = 1' },
  { mnemonic: 'ION', code: 0xf080, kind: 'io', bit: 7, description: 'Turn interrupt on (IEN <- 1)' },
  { mnemonic: 'IOF', code: 0xf040, kind: 'io', bit: 6, description: 'Turn interrupt off (IEN <- 0)' },
] as const;

export const PSEUDO_INSTRUCTIONS = new Set(['ORG', 'END', 'DEC', 'HEX']);

export const MRI_BY_NAME = new Map<string, MriDef>(
  MRI_TABLE.map((m) => [m.mnemonic, m])
);

export const MRI_BY_OPCODE = new Map<number, MriDef>(
  MRI_TABLE.map((m) => [m.opcode, m])
);

export const NON_MRI_BY_NAME = new Map<string, NonMriDef>(
  NON_MRI_TABLE.map((n) => [n.mnemonic, n])
);

export const NON_MRI_BY_CODE = new Map<number, NonMriDef>(
  NON_MRI_TABLE.map((n) => [n.code, n])
);

/** Format a number as uppercase hex with fixed width */
export function hex(value: number, width: number): string {
  const mask = width === 3 ? ADDR_MASK : width === 4 ? WORD_MASK : width === 2 ? BYTE_MASK : (1 << (width * 4)) - 1;
  return ((value & mask) >>> 0).toString(16).toUpperCase().padStart(width, '0');
}

/** Format a 16-bit word as grouped 4-nibble binary: `0010 0000 0000 0100` */
export function bin16(word: number, grouped = true): string {
  const raw = (word & WORD_MASK).toString(2).padStart(16, '0');
  if (!grouped) return raw;
  return `${raw.slice(0, 4)} ${raw.slice(4, 8)} ${raw.slice(8, 12)} ${raw.slice(12, 16)}`;
}

/** Interpret 16-bit unsigned word as signed two's complement (-32768..32767) */
export function toSigned16(word: number): number {
  const w = word & WORD_MASK;
  return w >= 0x8000 ? w - 0x10000 : w;
}

/** Disassemble a single 16-bit Mano word into symbolic form (Table 6.4 style) */
export function disassembleWord(word: number, symbolsByAddr?: Map<number, string>): string {
  const w = word & WORD_MASK;
  const iBit = (w >>> 15) & 1;
  const opcode = (w >>> 12) & 0x7;
  const addr = w & ADDR_MASK;

  if (opcode < 7) {
    const mri = MRI_BY_OPCODE.get(opcode)!;
    const target = symbolsByAddr?.get(addr) ?? hex(addr, 3);
    return iBit ? `${mri.mnemonic} ${target} I` : `${mri.mnemonic} ${target}`;
  }

  const exact = NON_MRI_BY_CODE.get(w);
  if (exact) return exact.mnemonic;

  // Check if multiple register/IO bits are set (legal in Mano hardware, rare in exams)
  if (iBit === 0 && (w & 0x0fff) !== 0) {
    const parts: string[] = [];
    for (const def of NON_MRI_TABLE) {
      if (def.kind === 'reg' && ((w >>> def.bit) & 1)) parts.push(def.mnemonic);
    }
    if (parts.length > 0) return parts.join('+');
  }
  if (iBit === 1 && (w & 0x0fc0) !== 0) {
    const parts: string[] = [];
    for (const def of NON_MRI_TABLE) {
      if (def.kind === 'io' && ((w >>> def.bit) & 1)) parts.push(def.mnemonic);
    }
    if (parts.length > 0) return parts.join('+');
  }

  return `HEX ${hex(w, 4)}`;
}
