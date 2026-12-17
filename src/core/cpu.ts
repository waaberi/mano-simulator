import {
  ADDR_MASK,
  BYTE_MASK,
  MEMORY_SIZE,
  WORD_MASK,
  disassembleWord,
  hex,
} from './isa.js';
import type {
  AssemblyResult,
  ControlSignals,
  CpuSnapshot,
  FlagsState,
  RegistersState,
  TickTrace,
} from './types.js';

function emptySignals(): ControlSignals {
  return {
    bus: 0,
    ar: { ld: false, inr: false, clr: false },
    pc: { ld: false, inr: false, clr: false },
    dr: { ld: false, inr: false, clr: false },
    ac: { ld: false, inr: false, clr: false },
    ir: { ld: false },
    tr: { ld: false, inr: false, clr: false },
    outr: { ld: false },
    mem: { read: false, write: false },
    sc: { clr: false, inr: false },
  };
}

export interface ManoCpuOptions {
  /** Initial PC (default 0) */
  entryPoint?: number;
  /** Initial FGO state (default 1 = output device ready, per Mano Ch. 5) */
  initialFgo?: 0 | 1;
  /** Maximum tick traces kept in memory (default 5000) */
  maxTraceHistory?: number;
}

/**
 * Cycle-accurate CEG2136 Mano 16-bit Basic Computer simulator.
 * Implements Table 5-6, Figure 5-11, Figure 5-13, and Figure 5-15 verbatim.
 */
export class ManoCpu {
  public readonly memory = new Uint16Array(MEMORY_SIZE);
  public trace: TickTrace[] = [];
  public outputLog: number[] = [];
  public inputQueue: number[] = [];

  private regs: RegistersState;
  private flags: FlagsState;
  private tickCount = 0;
  private instructionCount = 0;
  private entryPoint = 0;
  private initialFgo: 0 | 1 = 1;
  private maxTraceHistory = 5000;
  private programMemory = new Map<number, number>();
  private symbols = new Map<string, number>();
  private symbolsByAddr = new Map<number, string>();

  constructor(options: ManoCpuOptions = {}) {
    this.entryPoint = (options.entryPoint ?? 0) & ADDR_MASK;
    this.initialFgo = options.initialFgo ?? 1;
    this.maxTraceHistory = options.maxTraceHistory ?? 5000;
    this.regs = this.createInitialRegisters();
    this.flags = this.createInitialFlags();
  }

  private createInitialRegisters(): RegistersState {
    return {
      AR: 0,
      PC: this.entryPoint & ADDR_MASK,
      DR: 0,
      AC: 0,
      IR: 0,
      TR: 0,
      INPR: 0,
      OUTR: 0,
    };
  }

  private createInitialFlags(): FlagsState {
    return {
      E: 0,
      I: 0,
      S: 1,
      R: 0,
      IEN: 0,
      FGI: 0,
      FGO: this.initialFgo,
      SC: 0,
      T: 0,
      D: 0,
    };
  }

  public loadProgram(assembled: AssemblyResult, entryPointOverride?: number): void {
    this.programMemory = new Map(assembled.memory);
    this.symbols = new Map(assembled.symbols);
    this.symbolsByAddr = new Map();
    for (const [name, addr] of assembled.symbols.entries()) {
      if (!this.symbolsByAddr.has(addr)) this.symbolsByAddr.set(addr, name);
    }
    this.entryPoint = (entryPointOverride ?? assembled.entryPoint) & ADDR_MASK;
    this.reset();
  }

  public reset(entryPointOverride?: number): void {
    if (entryPointOverride !== undefined) {
      this.entryPoint = entryPointOverride & ADDR_MASK;
    }
    this.memory.fill(0);
    for (const [addr, word] of this.programMemory.entries()) {
      this.memory[addr & ADDR_MASK] = word & WORD_MASK;
    }
    this.regs = this.createInitialRegisters();
    this.flags = this.createInitialFlags();
    this.tickCount = 0;
    this.instructionCount = 0;
    this.trace = [];
    this.outputLog = [];
    this.inputQueue = [];
  }

  public getSnapshot(): CpuSnapshot {
    return {
      tick: this.tickCount,
      instructionCount: this.instructionCount,
      registers: { ...this.regs },
      flags: { ...this.flags },
      outputLog: [...this.outputLog],
    };
  }

  public getSymbols(): Map<string, number> {
    return new Map(this.symbols);
  }

  public getSymbolForAddress(addr: number): string | undefined {
    return this.symbolsByAddr.get(addr & ADDR_MASK);
  }

  public isHalted(): boolean {
    return this.flags.S === 0;
  }

  public setRegister(name: keyof RegistersState, value: number): void {
    if (name === 'AR' || name === 'PC') {
      this.regs[name] = value & ADDR_MASK;
    } else if (name === 'INPR' || name === 'OUTR') {
      this.regs[name] = value & BYTE_MASK;
    } else {
      this.regs[name] = value & WORD_MASK;
      if (name === 'IR') {
        this.flags.D = (this.regs.IR >>> 12) & 0x7;
      }
    }
  }

  public setFlag(name: 'E' | 'I' | 'S' | 'R' | 'IEN' | 'FGI' | 'FGO', value: 0 | 1): void {
    this.flags[name] = value ? 1 : 0;
  }

  public setMemory(addr: number, word: number): void {
    this.memory[addr & ADDR_MASK] = word & WORD_MASK;
  }

  public getMemory(addr: number): number {
    return this.memory[addr & ADDR_MASK];
  }

  /**
   * Simulate external input device placing a byte in INPR and raising FGI = 1.
   * If FGI is already 1, queues the byte until INP clears FGI.
   */
  public sendInput(byte: number): void {
    const b = byte & BYTE_MASK;
    if (this.flags.FGI === 0) {
      this.regs.INPR = b;
      this.flags.FGI = 1;
    } else {
      this.inputQueue.push(b);
    }
  }

  /**
   * Simulate output device finishing transmission and raising FGO = 1.
   */
  public setOutputReady(ready = true): void {
    this.flags.FGO = ready ? 1 : 0;
  }

  /**
   * Execute exactly ONE Mano Basic Computer clock tick (one T-state).
   * Returns null if the computer is already halted (S = 0).
   */
  public stepTick(): TickTrace | null {
    if (this.flags.S === 0) return null;

    const before = {
      registers: { ...this.regs },
      flags: { ...this.flags },
    };

    const signals = emptySignals();
    const T = this.flags.SC;
    const R = this.flags.R;
    const D = this.flags.D;
    const I = this.flags.I;

    // Hardware interrupt flip-flop check: T0' T1' T2' (IEN)(FGI + FGO): R <- 1
    const shouldRaiseR =
      T >= 3 && this.flags.IEN === 1 && (this.flags.FGI === 1 || this.flags.FGO === 1);

    let phase: TickTrace['phase'] = 'EXECUTE';
    let condition = '';
    let rtl = '';
    let mnemonic = T >= 2 ? disassembleWord(this.regs.IR, this.symbolsByAddr) : '';
    let memRead: { address: number; value: number } | undefined;
    let memWrite: { address: number; value: number } | undefined;
    let instructionCompleted = false;

    const advanceSc = () => {
      this.flags.SC = (this.flags.SC + 1) & 0x7;
      signals.sc.inr = true;
    };

    const clearSc = () => {
      this.flags.SC = 0;
      signals.sc.clr = true;
      instructionCompleted = true;
      this.instructionCount++;
    };

    if (R === 1) {
      // --- INTERRUPT CYCLE (RT0, RT1, RT2) ---
      phase = 'INTERRUPT';
      mnemonic = 'INT';
      if (T === 0) {
        condition = 'RT0';
        rtl = 'AR ← 0, TR ← PC';
        signals.bus = 2; // PC on bus
        signals.ar.clr = true;
        signals.tr.ld = true;
        this.regs.AR = 0;
        this.regs.TR = this.regs.PC & WORD_MASK;
        advanceSc();
      } else if (T === 1) {
        condition = 'RT1';
        rtl = 'M[AR] ← TR, PC ← 0';
        signals.bus = 6; // TR on bus
        signals.mem.write = true;
        signals.pc.clr = true;
        const addr = this.regs.AR & ADDR_MASK;
        this.memory[addr] = this.regs.TR & WORD_MASK;
        memWrite = { address: addr, value: this.regs.TR & WORD_MASK };
        this.regs.PC = 0;
        advanceSc();
      } else {
        condition = 'RT2';
        rtl = 'PC ← PC + 1, IEN ← 0, R ← 0, SC ← 0';
        signals.pc.inr = true;
        this.regs.PC = (this.regs.PC + 1) & ADDR_MASK;
        this.flags.IEN = 0;
        this.flags.R = 0;
        clearSc();
      }
    } else if (T === 0) {
      // --- FETCH T0 ---
      phase = 'FETCH';
      condition = "R'T0";
      rtl = 'AR ← PC';
      mnemonic = '';
      signals.bus = 2; // PC -> bus -> AR
      signals.ar.ld = true;
      this.regs.AR = this.regs.PC & ADDR_MASK;
      advanceSc();
    } else if (T === 1) {
      // --- FETCH T1 ---
      phase = 'FETCH';
      condition = "R'T1";
      rtl = 'IR ← M[AR], PC ← PC + 1';
      signals.bus = 7; // M[AR] -> bus -> IR
      signals.mem.read = true;
      signals.ir.ld = true;
      signals.pc.inr = true;
      const addr = this.regs.AR & ADDR_MASK;
      const word = this.memory[addr];
      memRead = { address: addr, value: word };
      this.regs.IR = word;
      this.regs.PC = (this.regs.PC + 1) & ADDR_MASK;
      mnemonic = disassembleWord(word, this.symbolsByAddr);
      advanceSc();
    } else if (T === 2) {
      // --- DECODE T2 ---
      phase = 'DECODE';
      condition = "R'T2";
      rtl = 'D0..D7 ← Decode IR(12-14), AR ← IR(0-11), I ← IR(15)';
      signals.bus = 5; // IR -> bus -> AR
      signals.ar.ld = true;
      this.flags.D = (this.regs.IR >>> 12) & 0x7;
      this.regs.AR = this.regs.IR & ADDR_MASK;
      this.flags.I = ((this.regs.IR >>> 15) & 1) as 0 | 1;
      mnemonic = disassembleWord(this.regs.IR, this.symbolsByAddr);
      advanceSc();
    } else if (T === 3 && D < 7) {
      // --- INDIRECT OR DIRECT WAIT AT T3 ---
      if (I === 1) {
        phase = 'INDIRECT';
        condition = "D7'IT3";
        rtl = 'AR ← M[AR]';
        signals.bus = 7;
        signals.mem.read = true;
        signals.ar.ld = true;
        const addr = this.regs.AR & ADDR_MASK;
        const ptr = this.memory[addr];
        memRead = { address: addr, value: ptr };
        this.regs.AR = ptr & ADDR_MASK;
      } else {
        phase = 'NOP';
        condition = "D7'I'T3";
        rtl = 'Nothing (direct address ready in AR)';
      }
      advanceSc();
    } else if (T === 3 && D === 7 && I === 0) {
      // --- REGISTER-REFERENCE INSTRUCTIONS (r = D7 I' T3) ---
      phase = 'EXECUTE';
      const bits = this.regs.IR & 0x0fff;
      const activeConds: string[] = [];
      const activeRtls: string[] = [];

      const oldAC = this.regs.AC;
      const oldE = this.flags.E;

      if (bits & 0x0800) {
        // CLA (B11)
        activeConds.push('rB11');
        activeRtls.push('AC ← 0');
        signals.ac.clr = true;
        this.regs.AC = 0;
      }
      if (bits & 0x0400) {
        // CLE (B10)
        activeConds.push('rB10');
        activeRtls.push('E ← 0');
        this.flags.E = 0;
      }
      if (bits & 0x0200) {
        // CMA (B9)
        activeConds.push('rB9');
        activeRtls.push("AC ← AC'");
        signals.ac.ld = true;
        this.regs.AC = (~this.regs.AC) & WORD_MASK;
      }
      if (bits & 0x0100) {
        // CME (B8)
        activeConds.push('rB8');
        activeRtls.push("E ← E'");
        this.flags.E = (this.flags.E ^ 1) as 0 | 1;
      }
      if (bits & 0x0080) {
        // CIR (B7)
        activeConds.push('rB7');
        activeRtls.push('AC ← shr AC, AC(15) ← E, E ← AC(0)');
        signals.ac.ld = true;
        const newE = (oldAC & 1) as 0 | 1;
        this.regs.AC = ((oldE << 15) | (oldAC >>> 1)) & WORD_MASK;
        this.flags.E = newE;
      }
      if (bits & 0x0040) {
        // CIL (B6)
        activeConds.push('rB6');
        activeRtls.push('AC ← shl AC, AC(0) ← E, E ← AC(15)');
        signals.ac.ld = true;
        const newE = ((oldAC >>> 15) & 1) as 0 | 1;
        this.regs.AC = (((oldAC << 1) & WORD_MASK) | oldE) & WORD_MASK;
        this.flags.E = newE;
      }
      if (bits & 0x0020) {
        // INC (B5) - Note: does NOT modify E
        activeConds.push('rB5');
        activeRtls.push('AC ← AC + 1');
        signals.ac.inr = true;
        this.regs.AC = (this.regs.AC + 1) & WORD_MASK;
      }
      if (bits & 0x0010) {
        // SPA (B4): skip if AC(15) = 0
        activeConds.push('rB4');
        const taken = ((oldAC >>> 15) & 1) === 0;
        activeRtls.push(taken ? 'AC(15)=0 → PC ← PC + 1' : 'AC(15)=1 (no skip)');
        if (taken) {
          signals.pc.inr = true;
          this.regs.PC = (this.regs.PC + 1) & ADDR_MASK;
        }
      }
      if (bits & 0x0008) {
        // SNA (B3): skip if AC(15) = 1
        activeConds.push('rB3');
        const taken = ((oldAC >>> 15) & 1) === 1;
        activeRtls.push(taken ? 'AC(15)=1 → PC ← PC + 1' : 'AC(15)=0 (no skip)');
        if (taken) {
          signals.pc.inr = true;
          this.regs.PC = (this.regs.PC + 1) & ADDR_MASK;
        }
      }
      if (bits & 0x0004) {
        // SZA (B2): skip if AC = 0
        activeConds.push('rB2');
        const taken = oldAC === 0;
        activeRtls.push(taken ? 'AC=0 → PC ← PC + 1' : 'AC≠0 (no skip)');
        if (taken) {
          signals.pc.inr = true;
          this.regs.PC = (this.regs.PC + 1) & ADDR_MASK;
        }
      }
      if (bits & 0x0002) {
        // SZE (B1): skip if E = 0
        activeConds.push('rB1');
        const taken = oldE === 0;
        activeRtls.push(taken ? 'E=0 → PC ← PC + 1' : 'E=1 (no skip)');
        if (taken) {
          signals.pc.inr = true;
          this.regs.PC = (this.regs.PC + 1) & ADDR_MASK;
        }
      }
      if (bits & 0x0001) {
        // HLT (B0)
        activeConds.push('rB0');
        activeRtls.push('S ← 0 (HALT)');
        this.flags.S = 0;
      }

      condition = activeConds.length ? activeConds.join(', ') : "D7I'T3 (r)";
      rtl = (activeRtls.length ? activeRtls.join(', ') + ', ' : '') + 'SC ← 0';
      clearSc();
    } else if (T === 3 && D === 7 && I === 1) {
      // --- INPUT-OUTPUT INSTRUCTIONS (p = D7 I T3) ---
      phase = 'EXECUTE';
      const bits = this.regs.IR & 0x0fff;
      const activeConds: string[] = [];
      const activeRtls: string[] = [];

      if (bits & 0x0800) {
        // INP (B11)
        activeConds.push('pB11');
        activeRtls.push('AC(0-7) ← INPR, FGI ← 0');
        signals.ac.ld = true;
        this.regs.AC = (this.regs.AC & 0xff00) | (this.regs.INPR & BYTE_MASK);
        this.flags.FGI = 0;
        // Load next queued input byte if any
        if (this.inputQueue.length > 0) {
          this.regs.INPR = this.inputQueue.shift()! & BYTE_MASK;
          this.flags.FGI = 1;
        }
      }
      if (bits & 0x0400) {
        // OUT (B10)
        activeConds.push('pB10');
        activeRtls.push('OUTR ← AC(0-7), FGO ← 0');
        signals.bus = 4; // AC -> bus -> OUTR
        signals.outr.ld = true;
        const outByte = this.regs.AC & BYTE_MASK;
        this.regs.OUTR = outByte;
        this.outputLog.push(outByte);
        this.flags.FGO = 0;
      }
      if (bits & 0x0200) {
        // SKI (B9)
        activeConds.push('pB9');
        const taken = this.flags.FGI === 1;
        activeRtls.push(taken ? 'FGI=1 → PC ← PC + 1' : 'FGI=0 (no skip)');
        if (taken) {
          signals.pc.inr = true;
          this.regs.PC = (this.regs.PC + 1) & ADDR_MASK;
        }
      }
      if (bits & 0x0100) {
        // SKO (B8)
        activeConds.push('pB8');
        const taken = this.flags.FGO === 1;
        activeRtls.push(taken ? 'FGO=1 → PC ← PC + 1' : 'FGO=0 (no skip)');
        if (taken) {
          signals.pc.inr = true;
          this.regs.PC = (this.regs.PC + 1) & ADDR_MASK;
        }
      }
      if (bits & 0x0080) {
        // ION (B7)
        activeConds.push('pB7');
        activeRtls.push('IEN ← 1');
        this.flags.IEN = 1;
      }
      if (bits & 0x0040) {
        // IOF (B6)
        activeConds.push('pB6');
        activeRtls.push('IEN ← 0');
        this.flags.IEN = 0;
      }

      condition = activeConds.length ? activeConds.join(', ') : 'D7IT3 (p)';
      rtl = (activeRtls.length ? activeRtls.join(', ') + ', ' : '') + 'SC ← 0';
      clearSc();
    } else {
      // --- MEMORY-REFERENCE INSTRUCTIONS (T4, T5, T6) ---
      phase = 'EXECUTE';
      const addr = this.regs.AR & ADDR_MASK;

      switch (D) {
        case 0: // AND
          if (T === 4) {
            condition = 'D0T4';
            rtl = 'DR ← M[AR]';
            signals.bus = 7;
            signals.mem.read = true;
            signals.dr.ld = true;
            const val = this.memory[addr];
            memRead = { address: addr, value: val };
            this.regs.DR = val;
            advanceSc();
          } else {
            condition = 'D0T5';
            rtl = 'AC ← AC ∧ DR, SC ← 0';
            signals.ac.ld = true;
            this.regs.AC = (this.regs.AC & this.regs.DR) & WORD_MASK;
            clearSc();
          }
          break;

        case 1: // ADD
          if (T === 4) {
            condition = 'D1T4';
            rtl = 'DR ← M[AR]';
            signals.bus = 7;
            signals.mem.read = true;
            signals.dr.ld = true;
            const val = this.memory[addr];
            memRead = { address: addr, value: val };
            this.regs.DR = val;
            advanceSc();
          } else {
            condition = 'D1T5';
            rtl = 'AC ← AC + DR, E ← Cout, SC ← 0';
            signals.ac.ld = true;
            const sum = this.regs.AC + this.regs.DR;
            this.regs.AC = sum & WORD_MASK;
            this.flags.E = (sum > WORD_MASK ? 1 : 0) as 0 | 1;
            clearSc();
          }
          break;

        case 2: // LDA
          if (T === 4) {
            condition = 'D2T4';
            rtl = 'DR ← M[AR]';
            signals.bus = 7;
            signals.mem.read = true;
            signals.dr.ld = true;
            const val = this.memory[addr];
            memRead = { address: addr, value: val };
            this.regs.DR = val;
            advanceSc();
          } else {
            condition = 'D2T5';
            rtl = 'AC ← DR, SC ← 0';
            signals.ac.ld = true;
            this.regs.AC = this.regs.DR & WORD_MASK;
            clearSc();
          }
          break;

        case 3: // STA
          condition = 'D3T4';
          rtl = 'M[AR] ← AC, SC ← 0';
          signals.bus = 4; // AC -> bus -> M[AR]
          signals.mem.write = true;
          this.memory[addr] = this.regs.AC & WORD_MASK;
          memWrite = { address: addr, value: this.regs.AC & WORD_MASK };
          clearSc();
          break;

        case 4: // BUN
          condition = 'D4T4';
          rtl = 'PC ← AR, SC ← 0';
          signals.bus = 1; // AR -> bus -> PC
          signals.pc.ld = true;
          this.regs.PC = this.regs.AR & ADDR_MASK;
          clearSc();
          break;

        case 5: // BSA
          if (T === 4) {
            condition = 'D5T4';
            rtl = 'M[AR] ← PC, AR ← AR + 1';
            signals.bus = 2; // PC -> bus -> M[AR]
            signals.mem.write = true;
            signals.ar.inr = true;
            this.memory[addr] = this.regs.PC & WORD_MASK;
            memWrite = { address: addr, value: this.regs.PC & WORD_MASK };
            this.regs.AR = (this.regs.AR + 1) & ADDR_MASK;
            advanceSc();
          } else {
            condition = 'D5T5';
            rtl = 'PC ← AR, SC ← 0';
            signals.bus = 1; // AR -> bus -> PC
            signals.pc.ld = true;
            this.regs.PC = this.regs.AR & ADDR_MASK;
            clearSc();
          }
          break;

        case 6: // ISZ
          if (T === 4) {
            condition = 'D6T4';
            rtl = 'DR ← M[AR]';
            signals.bus = 7;
            signals.mem.read = true;
            signals.dr.ld = true;
            const val = this.memory[addr];
            memRead = { address: addr, value: val };
            this.regs.DR = val;
            advanceSc();
          } else if (T === 5) {
            condition = 'D6T5';
            rtl = 'DR ← DR + 1';
            signals.dr.inr = true;
            this.regs.DR = (this.regs.DR + 1) & WORD_MASK;
            advanceSc();
          } else {
            condition = 'D6T6';
            signals.bus = 3; // DR -> bus -> M[AR]
            signals.mem.write = true;
            this.memory[addr] = this.regs.DR & WORD_MASK;
            memWrite = { address: addr, value: this.regs.DR & WORD_MASK };
            if (this.regs.DR === 0) {
              rtl = 'M[AR] ← DR, DR=0 → PC ← PC + 1, SC ← 0';
              signals.pc.inr = true;
              this.regs.PC = (this.regs.PC + 1) & ADDR_MASK;
            } else {
              rtl = 'M[AR] ← DR, DR≠0 (no skip), SC ← 0';
            }
            clearSc();
          }
          break;
      }
    }

    // Apply hardware interrupt flip-flop R <- 1 if condition held during T >= 3
    if (shouldRaiseR && R === 0) {
      this.flags.R = 1;
      rtl += ' | [INT: R ← 1]';
    }

    this.flags.T = this.flags.SC;
    this.tickCount++;

    const entry: TickTrace = {
      tick: this.tickCount,
      phase,
      condition,
      rtl,
      mnemonic,
      signals,
      before,
      after: {
        registers: { ...this.regs },
        flags: { ...this.flags },
      },
      memRead,
      memWrite,
      instructionCompleted,
    };

    this.trace.push(entry);
    if (this.trace.length > this.maxTraceHistory) {
      this.trace.shift();
    }

    return entry;
  }

  /**
   * Execute ticks until the current instruction (or interrupt cycle) finishes, or CPU halts.
   */
  public stepInstruction(): TickTrace[] {
    const ticks: TickTrace[] = [];
    if (this.flags.S === 0) return ticks;

    // Max 7 ticks per Mano instruction (T0..T6)
    for (let i = 0; i < 8; i++) {
      const t = this.stepTick();
      if (!t) break;
      ticks.push(t);
      if (t.instructionCompleted || this.isHalted()) break;
    }
    return ticks;
  }

  /**
   * Run until HLT (S = 0) or maxTicks is reached.
   */
  public run(maxTicks = 10000): { halted: boolean; ticksExecuted: number } {
    let executed = 0;
    while (this.flags.S === 1 && executed < maxTicks) {
      const t = this.stepTick();
      if (!t) break;
      executed++;
    }
    return { halted: this.flags.S === 0, ticksExecuted: executed };
  }

  /**
   * Format a compact one-line register & flag summary (handy for CLI & interpreter).
   */
  public formatState(): string {
    const r = this.regs;
    const f = this.flags;
    return [
      `PC=${hex(r.PC, 3)} AR=${hex(r.AR, 3)} IR=${hex(r.IR, 4)} DR=${hex(r.DR, 4)} AC=${hex(r.AC, 4)} TR=${hex(r.TR, 4)}`,
      `INPR=${hex(r.INPR, 2)} OUTR=${hex(r.OUTR, 2)}`,
      `E=${f.E} I=${f.I} S=${f.S} R=${f.R} IEN=${f.IEN} FGI=${f.FGI} FGO=${f.FGO} SC=T${f.SC} D${f.D}`,
    ].join(' | ');
  }
}
