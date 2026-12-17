#!/usr/bin/env node
import * as fs from 'node:fs';
import * as readline from 'node:readline';
import {
  COURSE_EXAMPLES,
  ManoCpu,
  assemble,
  bin16,
  convertProgram,
  disassembleWord,
  formatListing,
  formatTickRow,
  hex,
  runInterpreterCommand,
  toSigned16,
} from '../core/index.js';
import type { InputMode, ResolvedMode } from '../core/index.js';

function printHelp(): void {
  console.log(`manoasm — CEG2136 Mano 16-bit Basic Computer Compiler, Simulator & Interpreter

Usage:
  manoasm assemble <file> [options]    Assemble/compile a program (asm, symbolic, hex, or bin)
  manoasm run <file> [options]         Assemble and run a program on the Mano simulator
  manoasm repl [file] [options]        Launch interactive Mano interpreter / debugger
  manoasm disasm <hexWord>             Decode a 16-bit hex word into I, D0-D7, addr, symbolic
  manoasm examples [id]                List or print built-in CEG2136 course examples

Options:
  --mode <auto|asm|symbolic|hex|bin>   Input level (default: auto)
  --format <table|hex|bin|symbolic|asm|mif|json>  Output format for assemble (default: table)
  --strict                             Warn on labels > 3 chars or missing END
  --entry <hexAddr>                    Override initial PC (hex)
  --max-ticks <n>                      Max clock ticks for run (default: 10000)
  --flags, --trace                     Print tick-by-tick flags, registers, bus, and RTL
  --mem <hexAddr[:count]>              Inspect memory range after run (e.g. --mem 000:10)
  -o, --out <file>                     Write assemble output to file
  -h, --help                           Show this help
`);
}

interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Map<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();
  const valueFlags = new Set(['mode', 'format', 'entry', 'max-ticks', 'mem', 'out', 'o']);

  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      flags.set('help', true);
      i++;
    } else if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        flags.set(arg.slice(2, eq), arg.slice(eq + 1));
        i++;
      } else {
        const key = arg.slice(2);
        if (valueFlags.has(key) && i + 1 < argv.length) {
          flags.set(key, argv[i + 1]);
          i += 2;
        } else {
          flags.set(key, true);
          i++;
        }
      }
    } else if (arg === '-o' && i + 1 < argv.length) {
      flags.set('out', argv[i + 1]);
      i += 2;
    } else {
      positionals.push(arg);
      i++;
    }
  }

  const command = positionals.shift() ?? '';
  return { command, positionals, flags };
}

function readSource(filePath: string): string {
  if (filePath === '-') {
    return fs.readFileSync(0, 'utf8');
  }
  return fs.readFileSync(filePath, 'utf8');
}

function getMode(flags: Map<string, string | boolean>): InputMode {
  const m = String(flags.get('mode') ?? 'auto').toLowerCase();
  if (m === 'auto' || m === 'asm' || m === 'symbolic' || m === 'hex' || m === 'bin') {
    return m;
  }
  console.error(`Invalid --mode "${m}". Expected auto | asm | symbolic | hex | bin.`);
  process.exit(1);
}

function cmdAssemble(args: ParsedArgs): void {
  const file = args.positionals[0];
  if (!file) {
    console.error('Error: assemble requires a source file path (or "-" for stdin).');
    process.exit(1);
  }
  const source = readSource(file);
  const mode = getMode(args.flags);
  const strictLabels = Boolean(args.flags.get('strict'));
  const result = assemble(source, { mode, strictLabels });

  for (const d of result.diagnostics) {
    const tag = d.severity === 'error' ? 'ERROR' : 'WARN ';
    console.error(`[${tag}] line ${d.line}: ${d.message}`);
  }
  if (!result.ok) {
    process.exit(1);
  }

  const format = String(args.flags.get('format') ?? 'table').toLowerCase();
  let output = '';

  if (format === 'json') {
    output = JSON.stringify(
      {
        mode: result.mode,
        entryPoint: hex(result.entryPoint, 3),
        symbols: Object.fromEntries([...result.symbols.entries()].map(([k, v]) => [k, hex(v, 3)])),
        words: result.words.map((w) => ({
          address: hex(w.address, 3),
          hex: hex(w.word, 4),
          bin: bin16(w.word),
          kind: w.kind,
          label: w.label,
        })),
      },
      null,
      2
    );
  } else if (format === 'table') {
    const lines: string[] = [];
    lines.push(`Mode: ${result.mode} | Entry: ${hex(result.entryPoint, 3)} | Words: ${result.words.length}`);
    if (result.symbols.size > 0) {
      const symStr = [...result.symbols.entries()]
        .map(([k, v]) => `${k}=${hex(v, 3)}`)
        .join('  ');
      lines.push(`Symbols: ${symStr}`);
    }
    lines.push('');
    lines.push(formatListing(result));
    output = lines.join('\n');
  } else if (format === 'hex' || format === 'bin' || format === 'symbolic' || format === 'asm' || format === 'mif') {
    output = convertProgram(result, format as ResolvedMode | 'mif');
  } else {
    console.error(`Invalid --format "${format}".`);
    process.exit(1);
  }

  const outFile = args.flags.get('out');
  if (typeof outFile === 'string') {
    fs.writeFileSync(outFile, output + '\n', 'utf8');
    console.log(`Wrote ${format} output to ${outFile}`);
  } else {
    console.log(output);
  }
}

function cmdRun(args: ParsedArgs): void {
  const file = args.positionals[0];
  if (!file) {
    console.error('Error: run requires a source file path (or "-" for stdin).');
    process.exit(1);
  }
  const source = readSource(file);
  const mode = getMode(args.flags);
  const result = assemble(source, { mode, strictLabels: Boolean(args.flags.get('strict')) });

  for (const d of result.diagnostics) {
    console.error(`[${d.severity.toUpperCase()}] line ${d.line}: ${d.message}`);
  }
  if (!result.ok) process.exit(1);

  const entryStr = args.flags.get('entry');
  const entryPoint = typeof entryStr === 'string' ? parseInt(entryStr, 16) : result.entryPoint;
  const maxTicks = typeof args.flags.get('max-ticks') === 'string'
    ? parseInt(String(args.flags.get('max-ticks')), 10) || 10000
    : 10000;

  const cpu = new ManoCpu({ entryPoint });
  cpu.loadProgram(result, entryPoint);

  const showTrace = Boolean(args.flags.get('flags') || args.flags.get('trace'));
  const runRes = cpu.run(maxTicks);

  if (showTrace) {
    console.log('TICK COND     | REGISTERS (AR PC IR DR AC)                | FLAGS (E I S R IEN FGI FGO SC D BUS)               | RTL');
    console.log('-'.repeat(132));
    for (const t of cpu.trace) {
      console.log(formatTickRow(t));
    }
    console.log('-'.repeat(132));
  }

  const snap = cpu.getSnapshot();
  console.log(
    runRes.halted
      ? `HALTED after ${runRes.ticksExecuted} ticks (${snap.instructionCount} instructions)`
      : `STOPPED after ${runRes.ticksExecuted} ticks (max-ticks ${maxTicks} reached)`
  );
  console.log(cpu.formatState());
  console.log(`AC (signed dec) = ${toSigned16(snap.registers.AC)}`);

  if (snap.outputLog.length > 0) {
    const hexBytes = snap.outputLog.map((b) => hex(b, 2)).join(' ');
    const ascii = snap.outputLog.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('');
    console.log(`OUTR log: [${hexBytes}] ("${ascii}")`);
  }

  if (result.symbols.size > 0) {
    console.log('\nMemory at Symbols:');
    for (const [sym, addr] of result.symbols.entries()) {
      const w = cpu.getMemory(addr);
      console.log(`  ${sym.padEnd(6, ' ')} (${hex(addr, 3)}) = ${hex(w, 4)}  (${toSigned16(w)})`);
    }
  }

  const memFlag = args.flags.get('mem');
  if (typeof memFlag === 'string') {
    const [addrStr, countStr] = memFlag.split(':');
    const out = runInterpreterCommand(cpu, `mem ${addrStr} ${countStr ?? '8'}`);
    console.log('\n' + out.lines.join('\n'));
  }
}

function cmdRepl(args: ParsedArgs): void {
  const cpu = new ManoCpu();
  const file = args.positionals[0];

  if (file) {
    const source = readSource(file);
    const mode = getMode(args.flags);
    const res = assemble(source, { mode });
    for (const d of res.diagnostics) {
      console.error(`[${d.severity.toUpperCase()}] line ${d.line}: ${d.message}`);
    }
    if (!res.ok) process.exit(1);
    const entryStr = args.flags.get('entry');
    const entryPoint = typeof entryStr === 'string' ? parseInt(entryStr, 16) : res.entryPoint;
    cpu.loadProgram(res, entryPoint);
    console.log(`Loaded ${file} (${res.mode}, ${res.words.length} words, PC=${hex(entryPoint, 3)})`);
  }

  console.log('CEG2136 Mano Interpreter. Type "help" for commands, or enter any Mano instruction directly. Ctrl+C / "quit" to exit.');
  console.log(cpu.formatState());

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: 'mano> ',
  });

  rl.prompt();
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (trimmed === 'quit' || trimmed === 'exit' || trimmed === 'q') {
      rl.close();
      return;
    }
    const out = runInterpreterCommand(cpu, trimmed);
    for (const l of out.lines) {
      console.log(l);
    }
    rl.prompt();
  });

  rl.on('close', () => {
    process.exit(0);
  });
}

function cmdDisasm(args: ParsedArgs): void {
  const wordStr = args.positionals[0];
  if (!wordStr) {
    console.error('Usage: mano disasm <4-digit-hex>');
    process.exit(1);
  }
  const w = parseInt(wordStr, 16);
  if (Number.isNaN(w)) {
    console.error(`Invalid hex word "${wordStr}"`);
    process.exit(1);
  }
  const masked = w & 0xffff;
  const iBit = (masked >>> 15) & 1;
  const op = (masked >>> 12) & 0x7;
  const addr = masked & 0x0fff;
  console.log(`HEX:      ${hex(masked, 4)}`);
  console.log(`BIN:      ${bin16(masked)}`);
  console.log(`FIELDS:   I=${iBit}  D${op} (${op.toString(2).padStart(3, '0')})  ADDR=${hex(addr, 3)}`);
  console.log(`SYMBOLIC: ${disassembleWord(masked)}`);
}

function cmdExamples(args: ParsedArgs): void {
  const id = args.positionals[0];
  if (!id) {
    for (const ex of COURSE_EXAMPLES) {
      console.log(`${ex.id.padEnd(20, ' ')} [${ex.mode.padEnd(8, ' ')}] ${ex.title} (${ex.sourceRef})`);
    }
    return;
  }
  const found = COURSE_EXAMPLES.find((e) => e.id === id);
  if (!found) {
    console.error(`Unknown example "${id}". Run "mano examples" to list available IDs.`);
    process.exit(1);
  }
  console.log(found.code);
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  if (args.flags.get('help') || !args.command) {
    printHelp();
    process.exit(0);
  }

  switch (args.command) {
    case 'assemble':
    case 'asm':
    case 'compile':
      cmdAssemble(args);
      break;
    case 'run':
      cmdRun(args);
      break;
    case 'repl':
    case 'interpreter':
      cmdRepl(args);
      break;
    case 'disasm':
    case 'decode':
      cmdDisasm(args);
      break;
    case 'examples':
      cmdExamples(args);
      break;
    default:
      console.error(`Unknown command "${args.command}". Run "mano --help".`);
      process.exit(1);
  }
}

main();
