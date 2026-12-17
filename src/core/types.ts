/**
 * Core types for the CEG2136 Mano 16-bit Basic Computer.
 */

export type InputMode = 'auto' | 'asm' | 'symbolic' | 'hex' | 'bin';

export type ResolvedMode = Exclude<InputMode, 'auto'>;

export type BusSource = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

export const BUS_SOURCE_NAMES: Record<BusSource, string> = {
  0: 'NONE',
  1: 'AR',
  2: 'PC',
  3: 'DR',
  4: 'AC',
  5: 'IR',
  6: 'TR',
  7: 'M[AR]',
};

export interface ControlSignals {
  /** Common bus selection S2 S1 S0 (0 = idle, 1..7 = source) */
  bus: BusSource;
  ar: { ld: boolean; inr: boolean; clr: boolean };
  pc: { ld: boolean; inr: boolean; clr: boolean };
  dr: { ld: boolean; inr: boolean; clr: boolean };
  ac: { ld: boolean; inr: boolean; clr: boolean };
  ir: { ld: boolean };
  tr: { ld: boolean; inr: boolean; clr: boolean };
  outr: { ld: boolean };
  mem: { read: boolean; write: boolean };
  sc: { clr: boolean; inr: boolean };
}

export interface FlagsState {
  /** Extended AC / Carry flip-flop (1 bit) */
  E: 0 | 1;
  /** Indirect addressing flip-flop, IR(15) (1 bit) */
  I: 0 | 1;
  /** Start-Stop flip-flop: 1 = running, 0 = halted */
  S: 0 | 1;
  /** Interrupt flip-flop */
  R: 0 | 1;
  /** Interrupt Enable flip-flop */
  IEN: 0 | 1;
  /** Input flag */
  FGI: 0 | 1;
  /** Output flag */
  FGO: 0 | 1;
  /** Sequence Counter (0..6 -> T0..T6) */
  SC: number;
  /** Active timing signal T0..T6 */
  T: number;
  /** Decoded opcode D0..D7 (0..7), derived from IR(12..14) */
  D: number;
}

export interface RegistersState {
  /** 12-bit Address Register (0x000..0xFFF) */
  AR: number;
  /** 12-bit Program Counter (0x000..0xFFF) */
  PC: number;
  /** 16-bit Data Register */
  DR: number;
  /** 16-bit Accumulator */
  AC: number;
  /** 16-bit Instruction Register */
  IR: number;
  /** 16-bit Temporary Register */
  TR: number;
  /** 8-bit Input Register */
  INPR: number;
  /** 8-bit Output Register */
  OUTR: number;
}

export interface CpuSnapshot {
  tick: number;
  instructionCount: number;
  registers: RegistersState;
  flags: FlagsState;
  /** Output bytes emitted via OUT */
  outputLog: number[];
}

export interface TickTrace {
  /** 1-based clock tick number */
  tick: number;
  /** Phase name: FETCH, DECODE, INDIRECT, EXECUTE, INTERRUPT, NOP */
  phase: 'FETCH' | 'DECODE' | 'INDIRECT' | 'EXECUTE' | 'INTERRUPT' | 'NOP';
  /** Timing condition string, e.g., R'T0, D1T5, rB11, pB10, RT1 */
  condition: string;
  /** RTL microoperation(s) executed on this tick */
  rtl: string;
  /** Decoded instruction mnemonic if known */
  mnemonic: string;
  /** Control signals asserted during this clock tick */
  signals: ControlSignals;
  /** State BEFORE the clock edge */
  before: {
    registers: RegistersState;
    flags: FlagsState;
  };
  /** State AFTER the clock edge */
  after: {
    registers: RegistersState;
    flags: FlagsState;
  };
  /** Memory write that occurred on this tick, if any */
  memWrite?: { address: number; value: number };
  /** Memory read that occurred on this tick, if any */
  memRead?: { address: number; value: number };
  /** Whether this tick completed an instruction (or interrupt cycle) */
  instructionCompleted: boolean;
}

export interface AssembledWord {
  address: number;
  word: number;
  line: number;
  source: string;
  label?: string;
  comment?: string;
  kind: 'instruction' | 'data';
}

export interface AssemblyDiagnostic {
  line: number;
  severity: 'error' | 'warning';
  message: string;
  source?: string;
}

export interface AssemblyResult {
  ok: boolean;
  mode: ResolvedMode;
  words: AssembledWord[];
  /** Sparse memory map: address (0..4095) -> 16-bit word */
  memory: Map<number, number>;
  /** Address symbol table: label -> 12-bit address */
  symbols: Map<string, number>;
  /** Default starting PC (first ORG / first emitted address) */
  entryPoint: number;
  diagnostics: AssemblyDiagnostic[];
}

export interface AssembleOptions {
  mode?: InputMode;
  /** Enforce Mano textbook 1–3 char label rule as warnings */
  strictLabels?: boolean;
  /** Default starting address if no ORG is present (default 0) */
  defaultOrigin?: number;
}
