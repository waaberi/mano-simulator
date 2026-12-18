import { describe, expect, it } from 'vitest';
import {
  COURSE_EXAMPLES,
  ManoCpu,
  assemble,
  convertProgram,
  detectMode,
  disassembleWord,
  hex,
  runInterpreterCommand,
} from '../src/core/index.js';

describe('CEG2136 Mano Assembler (4 levels of freedom)', () => {
  it('assembles Lecture 14 Table 6.5 (asm), Table 6.3 (hex), and Table 6.2 (bin) identically', () => {
    const asmEx = COURSE_EXAMPLES.find((e) => e.id === 'add-two')!;
    const rAsm = assemble(asmEx.code);
    const hexCode = convertProgram(rAsm, 'hex');
    const binCode = convertProgram(rAsm, 'bin');

    expect(detectMode(asmEx.code)).toBe('asm');
    expect(detectMode(hexCode)).toBe('hex');
    expect(detectMode(binCode)).toBe('bin');

    const rHex = assemble(hexCode);
    const rBin = assemble(binCode);

    expect(rAsm.ok).toBe(true);
    expect(rHex.ok).toBe(true);
    expect(rBin.ok).toBe(true);

    expect([...rAsm.memory.entries()]).toEqual([...rHex.memory.entries()]);
    expect([...rAsm.memory.entries()]).toEqual([...rBin.memory.entries()]);
    expect(rAsm.memory.get(0)).toBe(0x2004);
    expect(rAsm.memory.get(1)).toBe(0x1005);
    expect(rAsm.memory.get(2)).toBe(0x3006);
    expect(rAsm.memory.get(3)).toBe(0x7001);
    expect(rAsm.memory.get(4)).toBe(0x0053);
    expect(rAsm.memory.get(5)).toBe(0xffe9);
    expect(rAsm.memory.get(6)).toBe(0x0000);
  });

  it('converts cleanly between asm -> hex -> bin -> symbolic', () => {
    const asmEx = COURSE_EXAMPLES.find((e) => e.id === 'add-two')!;
    const base = assemble(asmEx.code);
    const asHex = convertProgram(base, 'hex');
    const asBin = convertProgram(base, 'bin');
    const asSym = convertProgram(base, 'symbolic');
    const asMif = convertProgram(base, 'mif');

    expect(assemble(asHex, { mode: 'hex' }).memory).toEqual(base.memory);
    expect(assemble(asBin, { mode: 'bin' }).memory).toEqual(base.memory);
    expect(assemble(asSym, { mode: 'symbolic' }).memory).toEqual(base.memory);
    expect(asMif).toContain('000 : 2004;');
  });

  it('reports undefined symbol errors clearly', () => {
    const res = assemble('ORG 0\nLDA MISSING\nHLT\nEND');
    expect(res.ok).toBe(false);
    expect(res.diagnostics[0].message).toContain('MISSING');
  });
});

describe('CEG2136 Mano Cycle-Accurate CPU', () => {
  it('executes Lecture 14 Add Two Numbers (83 + -23 = 60, E = 1)', () => {
    const ex = COURSE_EXAMPLES.find((e) => e.id === 'add-two')!;
    const prog = assemble(ex.code);
    const cpu = new ManoCpu();
    cpu.loadProgram(prog);
    const res = cpu.run();

    expect(res.halted).toBe(true);
    const snap = cpu.getSnapshot();
    expect(snap.registers.AC).toBe(0x003c); // 60
    expect(snap.flags.E).toBe(1); // 0x0053 + 0xFFE9 = 0x1003C
    expect(cpu.getMemory(prog.symbols.get('Z')!)).toBe(0x003c);
  });

  it('matches Tutorial 10 Q6.1 (symbolic + hex addr)', () => {
    const ex = COURSE_EXAMPLES.find((e) => e.id === 'tut10-61')!;
    const prog = assemble(ex.code);
    expect(prog.mode).toBe('symbolic');
    const cpu = new ManoCpu();
    cpu.loadProgram(prog);
    cpu.run();

    expect(cpu.getSnapshot().registers.AC).toBe(0xc1a5 & 0x93c6);
    expect(cpu.getSnapshot().registers.PC).toBe(0x014);
    expect(cpu.getSnapshot().registers.IR).toBe(0x7001);
  });

  it('matches Final Sample A Q2.1 Indirect ADD (93AD) tick-by-tick', () => {
    const ex = COURSE_EXAMPLES.find((e) => e.id === 'indirect-add')!;
    const prog = assemble(ex.code);
    const cpu = new ManoCpu();
    cpu.loadProgram(prog, 0x3af);

    // Step 1: LDA 3B6
    cpu.stepInstruction();
    expect(cpu.getSnapshot().registers.AC).toBe(0x2ec3);
    expect(cpu.getSnapshot().registers.PC).toBe(0x3b0);

    // Step 2: ADD 3AD I (93AD) — verify T0..T5
    const ticks = cpu.stepInstruction();
    expect(ticks.map((t) => t.condition)).toEqual([
      "R'T0",
      "R'T1",
      "R'T2",
      "D7'IT3",
      'D1T4',
      'D1T5',
    ]);
    const snap = cpu.getSnapshot();
    expect(snap.registers.IR).toBe(0x93ad);
    expect(snap.registers.AR).toBe(0x3b5);
    expect(snap.registers.DR).toBe(0x3b9f);
    expect(snap.registers.AC).toBe(0x6a62);
    expect(snap.flags.E).toBe(0);
    expect(snap.flags.I).toBe(1);
    expect(snap.flags.SC).toBe(0);
  });

  it('executes Lecture 15 Pointer Loop Sum (ISZ + indirect ADD)', () => {
    const ex = COURSE_EXAMPLES.find((e) => e.id === 'loop-sum')!;
    const prog = assemble(ex.code);
    const cpu = new ManoCpu();
    cpu.loadProgram(prog);
    const res = cpu.run();

    expect(res.halted).toBe(true);
    expect(cpu.getMemory(prog.symbols.get('SUM')!)).toBe(100);
  });

  it('executes Lecture 17 Subroutine SH4 twice (BSA + indirect BUN)', () => {
    const ex = COURSE_EXAMPLES.find((e) => e.id === 'subroutine-sh4')!;
    const prog = assemble(ex.code);
    const cpu = new ManoCpu();
    cpu.loadProgram(prog);
    const res = cpu.run();

    expect(res.halted).toBe(true);
    expect(cpu.getMemory(prog.symbols.get('X')!)).toBe(0x2340);
    expect(cpu.getMemory(prog.symbols.get('Y')!)).toBe(0x3210);
  });

  it('respects Mano exam traps: INC does not change E, SPA skips on AC=0, CIR/CIL rotate through E', () => {
    const src = `
      ORG 0
      CLA
      CLE
      CMA      / AC = FFFF, E = 0
      INC      / AC = 0000, E MUST stay 0!
      SPA      / AC(15) = 0 -> skips next instruction
      HLT      / skipped!
      CME      / E = 1
      CIR      / AC = 8000, E = 0
      CIL      / AC = 0000, E = 1
      HLT
      END
    `;
    const cpu = new ManoCpu();
    cpu.loadProgram(assemble(src));
    cpu.run();
    const snap = cpu.getSnapshot();
    expect(snap.registers.AC).toBe(0x0000);
    expect(snap.flags.E).toBe(1);
    expect(snap.registers.PC).toBe(0x00a);
  });

  it('handles I/O (INP preserves high byte, OUT logs byte) and Interrupt Cycle (RT0-RT2)', () => {
    const src = `
      ORG 0
      HEX 0       / return address slot saved by RT1
      BUN ISR     / location 1: interrupt vector
      ORG 10
      ION
      CLA
      CMA         / AC = FFFF
      INP         / AC = FF41, FGI = 0
      OUT         / OUTR = 41, FGO = 0
      HLT
ISR,  IOF
      BUN 0 I     / return from interrupt
      END
    `;
    const cpu = new ManoCpu({ initialFgo: 0 });
    cpu.loadProgram(assemble(src), 0x010);

    // Execute ION (IEN <- 1)
    cpu.stepInstruction();
    expect(cpu.getSnapshot().flags.IEN).toBe(1);

    // Raise FGI = 1 with 'A' (0x41)
    cpu.sendInput(0x41);
    expect(cpu.getSnapshot().flags.FGI).toBe(1);

    // Next instruction CLA executes T0..T3; at T3 (T0'T1'T2' IEN FGI) hardware sets R <- 1
    cpu.stepInstruction();
    expect(cpu.getSnapshot().flags.R).toBe(1);

    // Next cycle is Interrupt Cycle RT0, RT1, RT2!
    const intTicks = cpu.stepInstruction();
    expect(intTicks.map((t) => t.condition)).toEqual(['RT0', 'RT1', 'RT2']);
    expect(cpu.getMemory(0)).toBe(0x012); // saved PC
    expect(cpu.getSnapshot().registers.PC).toBe(0x001);
    expect(cpu.getSnapshot().flags.IEN).toBe(0);
    expect(cpu.getSnapshot().flags.R).toBe(0);

    // Finish running through ISR and back to main program
    const res = cpu.run();
    expect(res.halted).toBe(true);
    expect(cpu.getSnapshot().registers.AC).toBe(0xff41);
    expect(cpu.getSnapshot().registers.OUTR).toBe(0x41);
    expect(cpu.getSnapshot().outputLog).toEqual([0x41]);
  });
});

describe('Interactive Interpreter', () => {
  it('executes immediate instructions and commands', () => {
    const cpu = new ManoCpu();
    expect(runInterpreterCommand(cpu, 'CLA').error).toBeUndefined();
    expect(runInterpreterCommand(cpu, 'INC').error).toBeUndefined();
    expect(runInterpreterCommand(cpu, 'INC').error).toBeUndefined();
    expect(cpu.getSnapshot().registers.AC).toBe(2);

    const dis = runInterpreterCommand(cpu, 'disasm 93AD');
    expect(dis.lines.join('\n')).toContain('ADD 3AD I');
    expect(disassembleWord(0x93ad)).toBe('ADD 3AD I');
    expect(disassembleWord(0xffe9)).toBe('HEX FFE9');
    expect(hex(0x003c, 4)).toBe('003C');
  });

  it('accepts ORG HEX <addr> alongside ORG <addr>', () => {
    const src = `
      ORG HEX 100
      LDA AX
      STA 9FF
      LDA BX
      BSA MUL
      STA P
      LDA AY
      STA 9FF
      LDA BY
      BSA MUL
      ADD P
      STA P
      HLT
      ORG HEX 9FF
MLP,  HEX 0000
MUL,  HEX 0000
      CMA
      INC
      STA CTR
      CLA
LOP,  ADD MLP
      ISZ CTR
      BUN LOP
      BUN MUL I
CTR,  HEX 0000
      ORG HEX F00
P,    HEX 0000
AX,   DEC 6
AY,   DEC 3
BX,   DEC 4
BY,   DEC 5
      END
    `;
    const res = assemble(src);
    expect(res.ok).toBe(true);
    expect(res.entryPoint).toBe(0x100);
    expect(res.symbols.get('MLP')).toBe(0x9ff);
    expect(res.symbols.get('MUL')).toBe(0xa00);
    expect(res.symbols.get('P')).toBe(0xf00);

    const cpu = new ManoCpu();
    cpu.loadProgram(res);
    const run = cpu.run();
    expect(run.halted).toBe(true);
    expect(cpu.getMemory(0xf00)).toBe(39); // 6*4 + 3*5 = 39
  });
});
