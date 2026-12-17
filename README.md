# Mano Basic Computer Simulator (CEG2136)

Assembler, cycle-accurate 16-bit Mano Basic Computer simulator, interactive web visualizer, and CLI (`manoasm`) built for CEG2136.

**Live demo:** https://waaberi.dev/mano-simulator/

## Features

- **Assembler & converter**: Supports assembly (`asm`), symbolic, hexadecimal (`hex`), binary (`bin`), and Quartus `.mif` output.
- **Cycle-accurate CPU**: Steps tick-by-tick through fetch, decode, indirect, execute, and interrupt cycles with full register, flag, common bus, and RTL inspection.
- **Web visualizer**: Browser-based editor, step/run controls, memory table, ISA/RTL/bus annex, and built-in CEG2136 course examples.
- **CLI & REPL**: Run, assemble, disassemble, and interactively debug programs from the terminal.

## Development

```bash
npm install
npm run dev        # Start local Vite dev server
npm run build      # Build library/CLI (dist/) and web app (dist-web/)
npm run typecheck  # TypeScript check
npm test           # Run Vitest suite
```

## CLI Usage

```bash
npm run build:lib
npx manoasm --help
npx manoasm examples
npx manoasm run <program.asm> --trace
npx manoasm repl [program.asm]
```
