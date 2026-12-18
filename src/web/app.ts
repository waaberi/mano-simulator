import {
  BUS_SOURCE_NAMES,
  COURSE_EXAMPLES,
  MRI_TABLE,
  ManoCpu,
  NON_MRI_TABLE,
  assemble,
  bin16,
  convertProgram,
  disassembleWord,
  formatListing,
  hex,
  toSigned16,
} from '../core/index.js';
import type {
  AssemblyResult,
  ControlSignals,
  InputMode,
  ResolvedMode,
  TickTrace,
} from '../core/index.js';

type OutputView = 'table' | ResolvedMode | 'mif';
type AnnexTab = 'isa' | 'rtl' | 'bus';
type LeftTab = 'source' | 'output';
type RightTab = 'memory' | 'trace';

function renderAnnexContent(tab: AnnexTab): string {
  if (tab === 'isa') {
    const mriRows = MRI_TABLE.map(
      (m) => `
      <tr>
        <td><b>${m.mnemonic}</b></td>
        <td>${m.directHex.toString(16).toUpperCase()}xxx / ${m.indirectHex.toString(16).toUpperCase()}xxx</td>
        <td class="desc-cell">${escapeHtml(m.description)}</td>
      </tr>`
    ).join('');

    const regRows = NON_MRI_TABLE.filter((n) => n.kind === 'reg')
      .map(
        (n) => `
      <tr>
        <td><b>${n.mnemonic}</b></td>
        <td>${hex(n.code, 4)}</td>
        <td class="desc-cell">${escapeHtml(n.description)}</td>
      </tr>`
      )
      .join('');

    const ioRows = NON_MRI_TABLE.filter((n) => n.kind === 'io')
      .map(
        (n) => `
      <tr>
        <td><b>${n.mnemonic}</b></td>
        <td>${hex(n.code, 4)}</td>
        <td class="desc-cell">${escapeHtml(n.description)}</td>
      </tr>`
      )
      .join('');

    return `
      <div class="annex-section-title">Memory-Reference (I=0 / I=1)</div>
      <table class="annex-table">
        <thead><tr><th>Sym</th><th>Hex</th><th>Description</th></tr></thead>
        <tbody>${mriRows}</tbody>
      </table>

      <div class="annex-section-title">Register-Reference (D7 I' T3 = r)</div>
      <table class="annex-table">
        <thead><tr><th>Sym</th><th>Hex</th><th>Description</th></tr></thead>
        <tbody>${regRows}</tbody>
      </table>

      <div class="annex-section-title">Input-Output (D7 I T3 = p)</div>
      <table class="annex-table">
        <thead><tr><th>Sym</th><th>Hex</th><th>Description</th></tr></thead>
        <tbody>${ioRows}</tbody>
      </table>

      <div class="annex-section-title">Pseudo-Instructions (Ch. 6)</div>
      <table class="annex-table">
        <tbody>
          <tr><td><b>ORG n</b></td><td class="desc-cell">Set location counter to hex address n</td></tr>
          <tr><td><b>DEC n</b></td><td class="desc-cell">Signed decimal 16-bit constant</td></tr>
          <tr><td><b>HEX n</b></td><td class="desc-cell">Hexadecimal 16-bit constant</td></tr>
          <tr><td><b>END</b></td><td class="desc-cell">End of symbolic program</td></tr>
        </tbody>
      </table>
    `;
  }

  if (tab === 'rtl') {
    const rows: [string, string][] = [
      ["R'T0", 'AR ← PC'],
      ["R'T1", 'IR ← M[AR], PC ← PC + 1'],
      ["R'T2", 'D0..D7 ← Decode IR(12-14), AR ← IR(0-11), I ← IR(15)'],
      ["D7'IT3", 'AR ← M[AR]'],
      ["T0'T1'T2'(IEN)(FGI+FGO)", 'R ← 1'],
      ['RT0', 'AR ← 0, TR ← PC'],
      ['RT1', 'M[AR] ← TR, PC ← 0'],
      ['RT2', 'PC ← PC + 1, IEN ← 0, R ← 0, SC ← 0'],
      ['D0T4 (AND)', 'DR ← M[AR]'],
      ['D0T5 (AND)', 'AC ← AC ∧ DR, SC ← 0'],
      ['D1T4 (ADD)', 'DR ← M[AR]'],
      ['D1T5 (ADD)', 'AC ← AC + DR, E ← Cout, SC ← 0'],
      ['D2T4 (LDA)', 'DR ← M[AR]'],
      ['D2T5 (LDA)', 'AC ← DR, SC ← 0'],
      ['D3T4 (STA)', 'M[AR] ← AC, SC ← 0'],
      ['D4T4 (BUN)', 'PC ← AR, SC ← 0'],
      ['D5T4 (BSA)', 'M[AR] ← PC, AR ← AR + 1'],
      ['D5T5 (BSA)', 'PC ← AR, SC ← 0'],
      ['D6T4 (ISZ)', 'DR ← M[AR]'],
      ['D6T5 (ISZ)', 'DR ← DR + 1'],
      ['D6T6 (ISZ)', 'M[AR] ← DR, if (DR=0) PC ← PC+1, SC ← 0'],
      ["r = D7I'T3", 'SC ← 0 (common to reg-ref)'],
      ['rB11 (CLA)', 'AC ← 0'],
      ['rB10 (CLE)', 'E ← 0'],
      ['rB9 (CMA)', "AC ← AC'"],
      ['rB8 (CME)', "E ← E'"],
      ['rB7 (CIR)', 'AC ← shr AC, AC(15) ← E, E ← AC(0)'],
      ['rB6 (CIL)', 'AC ← shl AC, AC(0) ← E, E ← AC(15)'],
      ['rB5 (INC)', 'AC ← AC + 1 (E unchanged)'],
      ['rB4 (SPA)', 'if (AC(15)=0) PC ← PC + 1'],
      ['rB3 (SNA)', 'if (AC(15)=1) PC ← PC + 1'],
      ['rB2 (SZA)', 'if (AC=0) PC ← PC + 1'],
      ['rB1 (SZE)', 'if (E=0) PC ← PC + 1'],
      ['rB0 (HLT)', 'S ← 0'],
      ['p = D7IT3', 'SC ← 0 (common to I/O)'],
      ['pB11 (INP)', 'AC(0-7) ← INPR, FGI ← 0'],
      ['pB10 (OUT)', 'OUTR ← AC(0-7), FGO ← 0'],
      ['pB9 (SKI)', 'if (FGI=1) PC ← PC + 1'],
      ['pB8 (SKO)', 'if (FGO=1) PC ← PC + 1'],
      ['pB7 (ION)', 'IEN ← 1'],
      ['pB6 (IOF)', 'IEN ← 0'],
    ];

    return `
      <div class="annex-section-title">Table 5-6 Control Functions &amp; RTL</div>
      <table class="annex-table">
        <thead><tr><th>Condition</th><th>Microoperation</th></tr></thead>
        <tbody>
          ${rows.map(([c, op]) => `<tr><td><b>${escapeHtml(c)}</b></td><td>${escapeHtml(op)}</td></tr>`).join('')}
        </tbody>
      </table>
    `;
  }

  return `
    <div class="annex-section-title">Fig. 2 Common Bus Selection (S2 S1 S0)</div>
    <table class="annex-table">
      <thead><tr><th>S2 S1 S0</th><th>Code</th><th>Source</th><th>Width</th></tr></thead>
      <tbody>
        <tr><td>0 0 1</td><td>1</td><td>AR</td><td>12-bit</td></tr>
        <tr><td>0 1 0</td><td>2</td><td>PC</td><td>12-bit</td></tr>
        <tr><td>0 1 1</td><td>3</td><td>DR</td><td>16-bit</td></tr>
        <tr><td>1 0 0</td><td>4</td><td>AC</td><td>16-bit</td></tr>
        <tr><td>1 0 1</td><td>5</td><td>IR</td><td>16-bit</td></tr>
        <tr><td>1 1 0</td><td>6</td><td>TR</td><td>16-bit</td></tr>
        <tr><td>1 1 1</td><td>7</td><td>M[AR] (4096 x 16)</td><td>16-bit</td></tr>
      </tbody>
    </table>

    <div class="annex-section-title">Fig. 5-5 Instruction Formats</div>
    <div class="annex-format-box">MRI (Opcode 000..110):
[ 15 | 14..12 | 11..0   ]
[  I | Opcode | Address ]

Register-Ref (Opcode 111, I=0):
[ 15..12 | 11..0             ]
[  0111  | Register op (B11..B0) ]

Input-Output (Opcode 111, I=1):
[ 15..12 | 11..6         | 5..0 ]
[  1111  | I/O op (B11..B6) | 000000 ]</div>

    <div class="annex-section-title">Registers Not on Bus Output</div>
    <table class="annex-table">
      <tbody>
        <tr><td><b>INPR</b></td><td class="desc-cell">8-bit input register (feeds AC(0-7) via ALU)</td></tr>
        <tr><td><b>OUTR</b></td><td class="desc-cell">8-bit output register (loaded from bus/AC(0-7))</td></tr>
      </tbody>
    </table>
  `;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function parseIoByte(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length === 3 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.charCodeAt(1) & 0xff;
  }
  if (/^[0-9A-Fa-f]{1,2}$/.test(trimmed)) {
    return parseInt(trimmed, 16) & 0xff;
  }
  if (trimmed.length === 1) {
    return trimmed.charCodeAt(0) & 0xff;
  }
  return null;
}

function summarizeSignals(sig: ControlSignals): string {
  const active: string[] = [];
  if (sig.bus !== 0) active.push(`BUS=${sig.bus}(${BUS_SOURCE_NAMES[sig.bus]})`);
  if (sig.mem.read) active.push('MEM.RD');
  if (sig.mem.write) active.push('MEM.WR');
  if (sig.ar.ld) active.push('AR.LD');
  if (sig.ar.inr) active.push('AR.INR');
  if (sig.ar.clr) active.push('AR.CLR');
  if (sig.pc.ld) active.push('PC.LD');
  if (sig.pc.inr) active.push('PC.INR');
  if (sig.pc.clr) active.push('PC.CLR');
  if (sig.dr.ld) active.push('DR.LD');
  if (sig.dr.inr) active.push('DR.INR');
  if (sig.ac.ld) active.push('AC.LD');
  if (sig.ac.inr) active.push('AC.INR');
  if (sig.ac.clr) active.push('AC.CLR');
  if (sig.ir.ld) active.push('IR.LD');
  if (sig.tr.ld) active.push('TR.LD');
  if (sig.outr.ld) active.push('OUTR.LD');
  if (sig.sc.clr) active.push('SC.CLR');
  if (sig.sc.inr) active.push('SC.INR');
  return active.join('  ') || 'IDLE';
}

export function mountApp(root: HTMLElement): void {
  const cpu = new ManoCpu();
  let currentMode: InputMode = 'auto';
  let lastAssembly: AssemblyResult = assemble(COURSE_EXAMPLES[0].code, { mode: 'auto' });
  let showAnnex = window.innerWidth >= 1280;
  let showIo = false;
  let flagsEditable = false;
  let annexTab: AnnexTab = 'isa';
  let activeLeftTab: LeftTab = 'source';
  let activeRightTab: RightTab = 'memory';
  let outputView: OutputView = 'table';
  let memFilter = '';
  const systemDarkQuery = window.matchMedia('(prefers-color-scheme: dark)');
  let storedTheme: string | null = null;
  try {
    storedTheme = localStorage.getItem('mano-theme');
  } catch {
    storedTheme = null;
  }
  let darkTheme = storedTheme ? storedTheme === 'dark' : systemDarkQuery.matches;
  document.documentElement.setAttribute('data-theme', darkTheme ? 'dark' : 'light');

  cpu.loadProgram(lastAssembly);

  root.innerHTML = `
    <div class="app-shell">
      <header class="topbar">
        <div class="brand">
          MANO <span class="brand-sub">CEG2136</span>
        </div>
        <div class="toolbar">
          <div class="toolbar-group">
            <select id="example-select" class="select" title="Load CEG2136 example">
              ${COURSE_EXAMPLES.map((ex) => `<option value="${ex.id}">${ex.title}</option>`).join('')}
            </select>
            <select id="mode-select" class="select" title="Input syntax level">
              <option value="auto" selected>Input: Auto</option>
              <option value="asm">Input: Assembly</option>
              <option value="symbolic">Input: Symbolic</option>
              <option value="hex">Input: Hex</option>
              <option value="bin">Input: Binary</option>
            </select>
          </div>
          <span class="sep"></span>
          <div class="toolbar-group">
            <button id="btn-assemble" class="btn btn-primary" title="Assemble (Ctrl/Cmd+Enter)">Assemble</button>
            <button id="btn-tick" class="btn" title="Execute 1 clock cycle (T0-T6)">Tick</button>
            <button id="btn-step" class="btn" title="Execute 1 instruction">Step</button>
            <button id="btn-run" class="btn" title="Run until HLT">Run</button>
            <button id="btn-reset" class="btn">Reset</button>
          </div>
          <span class="sep"></span>
          <div class="toolbar-group">
            <button id="btn-toggle-annex" class="btn ${showAnnex ? 'btn-active' : ''}" title="Toggle CEG2136 Exam Annex manual">Annex</button>
            <button id="btn-theme" class="btn" title="Toggle theme">${darkTheme ? 'Light' : 'Dark'}</button>
          </div>
        </div>
      </header>

      <main class="workspace">
        <section class="col-left">
          <div class="pane full-pane">
            <div class="pane-header">
              <div class="tabs">
                <button id="tab-source" class="tab-btn active">Source</button>
                <button id="tab-output" class="tab-btn">Compiled Output</button>
              </div>
              <div class="pane-header-actions" id="source-controls">
                <span id="detected-mode" class="pill-badge">asm</span>
              </div>
              <div class="pane-header-actions" id="output-controls" style="display:none">
                <button class="btn btn-xs btn-active" data-out="table">Table</button>
                <button class="btn btn-xs" data-out="asm">ASM</button>
                <button class="btn btn-xs" data-out="symbolic">Symbolic</button>
                <button class="btn btn-xs" data-out="hex">Hex</button>
                <button class="btn btn-xs" data-out="bin">Bin</button>
                <button class="btn btn-xs" data-out="mif">.mif</button>
                <button id="btn-copy-out" class="btn btn-xs">Copy</button>
              </div>
            </div>
            <div id="panel-source" class="tab-body">
              <textarea id="code-editor" class="code-editor" spellcheck="false"></textarea>
            </div>
            <div id="panel-output" class="tab-body" style="display:none">
              <pre id="listing-pre" class="listing-pre"></pre>
            </div>
            <div id="diag-bar" class="diag-bar"></div>
          </div>
        </section>

        <section class="col-right">
          <div class="cpu-section">
            <div id="reg-grid" class="reg-grid"></div>
            <div id="flags-row" class="flags-row"></div>
            <div id="rtl-strip" class="rtl-strip"></div>
            <div id="io-strip" class="io-strip hidden">
              <span class="io-label">I/O</span>
              <input id="io-byte" class="io-input" type="text" placeholder="hex/'A'" value="41" title="Hex byte (e.g. 41) or char ('A')" />
              <button id="btn-send-in" class="btn btn-xs">Send to INPR</button>
              <button id="btn-set-fgo" class="btn btn-xs">Set FGO=1</button>
              <span id="io-log" class="io-log"></span>
            </div>
          </div>

          <div class="pane right-lower-pane">
            <div class="pane-header">
              <div class="tabs">
                <button id="tab-memory" class="tab-btn active">Memory</button>
                <button id="tab-trace" class="tab-btn">Flags &amp; RTL <span id="tick-count-badge" class="tab-count">0</span></button>
              </div>
              <div class="pane-header-actions" id="memory-controls">
                <input id="mem-filter" class="mem-filter" type="text" placeholder="Jump hex..." title="Enter hex address (e.g. 150)" />
              </div>
              <div class="pane-header-actions" id="trace-controls" style="display:none">
                <span id="trace-summary-badge" class="pill-badge">0 ticks, 0 instr</span>
              </div>
            </div>

            <div id="panel-memory" class="tab-body">
              <div class="table-scroll">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>Addr</th>
                      <th>Label</th>
                      <th>Hex</th>
                      <th>Binary</th>
                      <th>Symbolic</th>
                      <th>Signed</th>
                    </tr>
                  </thead>
                  <tbody id="mem-body"></tbody>
                </table>
              </div>
            </div>

            <div id="panel-trace" class="tab-body" style="display:none">
              <div id="flags-trace-scroll" class="table-scroll">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Cond</th>
                      <th>Bus</th>
                      <th>AR</th>
                      <th>PC</th>
                      <th>IR</th>
                      <th>DR</th>
                      <th>AC</th>
                      <th>E</th>
                      <th>I</th>
                      <th>S</th>
                      <th>R</th>
                      <th>IEN</th>
                      <th>FGI</th>
                      <th>FGO</th>
                      <th>SC</th>
                      <th>D</th>
                      <th>RTL</th>
                    </tr>
                  </thead>
                  <tbody id="flags-trace-body"></tbody>
                </table>
              </div>
            </div>
          </div>
        </section>

        <div id="annex-backdrop" class="annex-backdrop ${showAnnex ? '' : 'hidden'}"></div>
        <aside id="annex-drawer" class="annex-drawer ${showAnnex ? '' : 'hidden'}">
          <div class="pane-header">
            <span>Exam Annex</span>
            <div class="pane-header-actions">
              <div class="tabs">
                <button class="tab-btn active" data-annex="isa">ISA</button>
                <button class="tab-btn" data-annex="rtl">RTL</button>
                <button class="tab-btn" data-annex="bus">Bus</button>
              </div>
              <button id="btn-close-annex" class="btn btn-xs" title="Close Annex">&times;</button>
            </div>
          </div>
          <div id="annex-body" class="annex-body"></div>
        </aside>
      </main>
    </div>
  `;

  const editorEl = root.querySelector<HTMLTextAreaElement>('#code-editor')!;
  const diagBarEl = root.querySelector<HTMLDivElement>('#diag-bar')!;
  const detectedModeEl = root.querySelector<HTMLSpanElement>('#detected-mode')!;
  const exampleSelectEl = root.querySelector<HTMLSelectElement>('#example-select')!;
  const modeSelectEl = root.querySelector<HTMLSelectElement>('#mode-select')!;
  const regGridEl = root.querySelector<HTMLDivElement>('#reg-grid')!;
  const flagsRowEl = root.querySelector<HTMLDivElement>('#flags-row')!;
  const rtlStripEl = root.querySelector<HTMLDivElement>('#rtl-strip')!;
  const ioStripEl = root.querySelector<HTMLDivElement>('#io-strip')!;
  const ioLogEl = root.querySelector<HTMLSpanElement>('#io-log')!;
  const ioByteEl = root.querySelector<HTMLInputElement>('#io-byte')!;
  const flagsTraceBodyEl = root.querySelector<HTMLTableSectionElement>('#flags-trace-body')!;
  const flagsTraceScrollEl = root.querySelector<HTMLDivElement>('#flags-trace-scroll')!;
  const tickCountBadgeEl = root.querySelector<HTMLSpanElement>('#tick-count-badge')!;
  const traceSummaryBadgeEl = root.querySelector<HTMLSpanElement>('#trace-summary-badge')!;
  const memBodyEl = root.querySelector<HTMLTableSectionElement>('#mem-body')!;
  const memFilterEl = root.querySelector<HTMLInputElement>('#mem-filter')!;
  const listingPreEl = root.querySelector<HTMLPreElement>('#listing-pre')!;
  const btnToggleAnnex = root.querySelector<HTMLButtonElement>('#btn-toggle-annex')!;
  const btnCloseAnnex = root.querySelector<HTMLButtonElement>('#btn-close-annex')!;
  const annexDrawerEl = root.querySelector<HTMLElement>('#annex-drawer')!;
  const annexBackdropEl = root.querySelector<HTMLDivElement>('#annex-backdrop')!;
  const annexBodyEl = root.querySelector<HTMLDivElement>('#annex-body')!;
  const btnTheme = root.querySelector<HTMLButtonElement>('#btn-theme')!;
  const tabSourceEl = root.querySelector<HTMLButtonElement>('#tab-source')!;
  const tabOutputEl = root.querySelector<HTMLButtonElement>('#tab-output')!;
  const panelSourceEl = root.querySelector<HTMLDivElement>('#panel-source')!;
  const panelOutputEl = root.querySelector<HTMLDivElement>('#panel-output')!;
  const sourceControlsEl = root.querySelector<HTMLDivElement>('#source-controls')!;
  const outputControlsEl = root.querySelector<HTMLDivElement>('#output-controls')!;
  const tabMemoryEl = root.querySelector<HTMLButtonElement>('#tab-memory')!;
  const tabTraceEl = root.querySelector<HTMLButtonElement>('#tab-trace')!;
  const panelMemoryEl = root.querySelector<HTMLDivElement>('#panel-memory')!;
  const panelTraceEl = root.querySelector<HTMLDivElement>('#panel-trace')!;
  const memoryControlsEl = root.querySelector<HTMLDivElement>('#memory-controls')!;
  const traceControlsEl = root.querySelector<HTMLDivElement>('#trace-controls')!;
  const btnCopyOut = root.querySelector<HTMLButtonElement>('#btn-copy-out')!;

  editorEl.value = COURSE_EXAMPLES[0].code;

  function setAnnexVisible(visible: boolean): void {
    showAnnex = visible;
    annexDrawerEl.classList.toggle('hidden', !showAnnex);
    annexBackdropEl.classList.toggle('hidden', !showAnnex);
    btnToggleAnnex.classList.toggle('btn-active', showAnnex);
  }

  function getOutputText(): string {
    if (!lastAssembly.ok) {
      return 'Fix assembly errors to view compiled output.';
    }
    if (outputView === 'table') {
      const symLines =
        lastAssembly.symbols.size > 0
          ? 'SYMBOL TABLE:\n' +
            [...lastAssembly.symbols.entries()]
              .map(([k, v]) => `  ${k.padEnd(6, ' ')} -> ${hex(v, 3)}`)
              .join('\n') +
            '\n\n'
          : '';
      return symLines + formatListing(lastAssembly);
    }
    return convertProgram(lastAssembly, outputView);
  }

  function renderOutput(): void {
    listingPreEl.textContent = getOutputText();
  }

  function renderCpu(): void {
    const snap = cpu.getSnapshot();
    const lastTick: TickTrace | undefined = cpu.trace[cpu.trace.length - 1];
    const r = snap.registers;
    const f = snap.flags;
    const prevR = lastTick?.before.registers;
    const prevF = lastTick?.before.flags;

    const regs: { name: keyof typeof r; width: number; sub?: string }[] = [
      { name: 'PC', width: 3, sub: '12b' },
      { name: 'AR', width: 3, sub: '12b' },
      { name: 'IR', width: 4, sub: snap.tick === 0 && r.IR === 0 ? '16b' : disassembleWord(r.IR) },
      { name: 'DR', width: 4, sub: String(toSigned16(r.DR)) },
      { name: 'AC', width: 4, sub: String(toSigned16(r.AC)) },
      { name: 'TR', width: 4, sub: '16b' },
      { name: 'INPR', width: 2, sub: r.INPR >= 32 && r.INPR < 127 ? `'${String.fromCharCode(r.INPR)}'` : '8b' },
      { name: 'OUTR', width: 2, sub: r.OUTR >= 32 && r.OUTR < 127 ? `'${String.fromCharCode(r.OUTR)}'` : '8b' },
    ];

    regGridEl.innerHTML = regs
      .map((item) => {
        const changed = prevR !== undefined && prevR[item.name] !== r[item.name];
        return `
          <div class="reg-card ${changed ? 'changed' : ''}">
            <span class="reg-name">${item.name}</span>
            <span class="reg-val">${hex(r[item.name], item.width)}</span>
            <span class="reg-sub">${escapeHtml(item.sub ?? '')}</span>
          </div>
        `;
      })
      .join('');

    const toggleableFlags: ('E' | 'I' | 'S' | 'R' | 'IEN' | 'FGI' | 'FGO')[] = [
      'E',
      'I',
      'S',
      'R',
      'IEN',
      'FGI',
      'FGO',
    ];

    const flagPills = toggleableFlags
      .map((k) => {
        const val = f[k];
        const changed = prevF !== undefined && prevF[k] !== val;
        if (flagsEditable) {
          return `<button class="flag-pill ${val ? 'on' : ''} ${changed ? 'changed' : ''}" data-flag="${k}" title="Click to toggle ${k}"><span class="flag-k">${k}</span><span>${val}</span></button>`;
        }
        return `<span class="flag-pill readonly ${val ? 'on' : ''} ${changed ? 'changed' : ''}"><span class="flag-k">${k}</span><span>${val}</span></span>`;
      })
      .join('');

    const busNum = lastTick?.signals.bus ?? 0;
    const extraPills = `
      <span class="flag-pill readonly"><span class="flag-k">SC</span><span>T${f.SC}</span></span>
      <span class="flag-pill readonly"><span class="flag-k">DEC</span><span>D${f.D}</span></span>
      <span class="flag-pill readonly"><span class="flag-k">BUS</span><span>${busNum} (${BUS_SOURCE_NAMES[busNum]})</span></span>
      <div class="flags-actions">
        <button id="btn-toggle-io" class="btn btn-xs ${showIo ? 'btn-active' : ''}" title="Toggle INPR / OUTR controls">I/O</button>
        <button id="btn-edit-flags" class="btn btn-xs ${flagsEditable ? 'btn-active' : ''}" title="Allow clicking flags to toggle them manually">${flagsEditable ? 'Lock Flags' : 'Edit Flags'}</button>
      </div>
    `;

    flagsRowEl.innerHTML = flagPills + extraPills;
    ioStripEl.classList.toggle('hidden', !showIo && snap.outputLog.length === 0);

    if (lastTick) {
      rtlStripEl.innerHTML = `
        <div class="rtl-main"><span class="rtl-cond">${escapeHtml(lastTick.condition)}</span><span>${escapeHtml(lastTick.rtl)}</span></div>
        <div class="signals-list">${escapeHtml(summarizeSignals(lastTick.signals))}</div>
      `;
    } else {
      rtlStripEl.innerHTML = `
        <div class="rtl-main"><span class="rtl-cond">READY</span><span>PC=${hex(r.PC, 3)}, SC=T0</span></div>
        <div class="signals-list">IDLE</div>
      `;
    }

    if (snap.outputLog.length > 0) {
      const ascii = snap.outputLog.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('');
      const hexList = snap.outputLog.map((b) => hex(b, 2)).join(' ');
      ioLogEl.textContent = `OUT: [${hexList}] "${ascii}"`;
    } else {
      ioLogEl.textContent = '';
    }

    tickCountBadgeEl.textContent = String(snap.tick);
    traceSummaryBadgeEl.textContent = `${snap.tick} ticks, ${snap.instructionCount} instr`;
    const recentTraces = cpu.trace.slice(-250);
    flagsTraceBodyEl.innerHTML = recentTraces
      .map((t, idx) => {
        const bR = t.before.registers;
        const aR = t.after.registers;
        const bF = t.before.flags;
        const aF = t.after.flags;
        const isLatest = idx === recentTraces.length - 1;
        const c = (changed: boolean) => (changed ? ' class="cell-changed"' : '');
        return `
          <tr class="${isLatest ? 'row-latest' : ''}">
            <td>${t.tick}</td>
            <td>${escapeHtml(t.condition)}</td>
            <td>${t.signals.bus}</td>
            <td${c(bR.AR !== aR.AR)}>${hex(aR.AR, 3)}</td>
            <td${c(bR.PC !== aR.PC)}>${hex(aR.PC, 3)}</td>
            <td${c(bR.IR !== aR.IR)}>${hex(aR.IR, 4)}</td>
            <td${c(bR.DR !== aR.DR)}>${hex(aR.DR, 4)}</td>
            <td${c(bR.AC !== aR.AC)}>${hex(aR.AC, 4)}</td>
            <td${c(bF.E !== aF.E)}>${aF.E}</td>
            <td${c(bF.I !== aF.I)}>${aF.I}</td>
            <td${c(bF.S !== aF.S)}>${aF.S}</td>
            <td${c(bF.R !== aF.R)}>${aF.R}</td>
            <td${c(bF.IEN !== aF.IEN)}>${aF.IEN}</td>
            <td${c(bF.FGI !== aF.FGI)}>${aF.FGI}</td>
            <td${c(bF.FGO !== aF.FGO)}>${aF.FGO}</td>
            <td${c(bF.SC !== aF.SC)}>T${aF.SC}</td>
            <td${c(bF.D !== aF.D)}>D${aF.D}</td>
            <td>${escapeHtml(t.rtl)}</td>
          </tr>
        `;
      })
      .join('');
    flagsTraceScrollEl.scrollTop = flagsTraceScrollEl.scrollHeight;

    const addrSet = new Set<number>();
    for (const w of lastAssembly.words) addrSet.add(w.address);
    for (let i = 0; i < cpu.memory.length; i++) {
      if (cpu.memory[i] !== 0) addrSet.add(i);
    }
    addrSet.add(r.PC);
    addrSet.add(r.AR);

    const filterTrim = memFilter.trim();
    if (/^[0-9A-Fa-f]{1,3}$/.test(filterTrim)) {
      const base = parseInt(filterTrim, 16);
      addrSet.clear();
      for (let i = 0; i < 24; i++) {
        addrSet.add((base + i) & 0xfff);
      }
    }

    const addrs = [...addrSet].sort((a, b) => a - b).slice(0, 128);
    const symByAddr = new Map<number, string>();
    for (const [name, a] of cpu.getSymbols().entries()) {
      if (!symByAddr.has(a)) symByAddr.set(a, name);
    }
    const kindByAddr = new Map<number, 'instruction' | 'data'>();
    for (const w of lastAssembly.words) {
      kindByAddr.set(w.address, w.kind);
    }

    memBodyEl.innerHTML = addrs
      .map((addr) => {
        const word = cpu.getMemory(addr);
        const sym = symByAddr.get(addr) ?? '';
        const isPc = addr === r.PC;
        const isAr = addr === r.AR;
        const rowClass = isPc ? 'row-pc' : isAr ? 'row-ar' : '';
        const marker = isPc ? '> ' : '  ';
        const isInstruction = kindByAddr.get(addr) === 'instruction';
        const symbolic = isInstruction ? disassembleWord(word, symByAddr) : '—';
        return `
          <tr class="${rowClass}">
            <td>${marker}${hex(addr, 3)}</td>
            <td>${escapeHtml(sym)}</td>
            <td>${hex(word, 4)}</td>
            <td>${bin16(word)}</td>
            <td class="${isInstruction ? '' : 'cell-muted'}">${escapeHtml(symbolic)}</td>
            <td>${toSigned16(word)}</td>
          </tr>
        `;
      })
      .join('');
  }

  function doAssemble(): void {
    lastAssembly = assemble(editorEl.value, { mode: currentMode });
    detectedModeEl.textContent = lastAssembly.mode;

    if (lastAssembly.ok) {
      cpu.loadProgram(lastAssembly);
      const warnCount = lastAssembly.diagnostics.length;
      diagBarEl.className = 'diag-bar is-ok';
      diagBarEl.textContent =
        `OK (${lastAssembly.mode.toUpperCase()})  ${lastAssembly.words.length} words  Entry PC=${hex(lastAssembly.entryPoint, 3)}` +
        (warnCount ? `  (${warnCount} warnings)` : '');
    } else {
      diagBarEl.className = 'diag-bar has-error';
      diagBarEl.textContent = lastAssembly.diagnostics
        .map((d) => `Line ${d.line} [${d.severity}]: ${d.message}`)
        .join('\n');
    }

    renderOutput();
    renderCpu();
  }

  // Tab switchers
  function switchLeftTab(tab: LeftTab): void {
    activeLeftTab = tab;
    tabSourceEl.classList.toggle('active', tab === 'source');
    tabOutputEl.classList.toggle('active', tab === 'output');
    panelSourceEl.style.display = tab === 'source' ? 'flex' : 'none';
    panelOutputEl.style.display = tab === 'output' ? 'flex' : 'none';
    sourceControlsEl.style.display = tab === 'source' ? 'flex' : 'none';
    outputControlsEl.style.display = tab === 'output' ? 'flex' : 'none';
  }

  function switchRightTab(tab: RightTab): void {
    activeRightTab = tab;
    tabMemoryEl.classList.toggle('active', tab === 'memory');
    tabTraceEl.classList.toggle('active', tab === 'trace');
    panelMemoryEl.style.display = tab === 'memory' ? 'flex' : 'none';
    panelTraceEl.style.display = tab === 'trace' ? 'flex' : 'none';
    memoryControlsEl.style.display = tab === 'memory' ? 'flex' : 'none';
    traceControlsEl.style.display = tab === 'trace' ? 'flex' : 'none';
    if (tab === 'trace') {
      flagsTraceScrollEl.scrollTop = flagsTraceScrollEl.scrollHeight;
    }
  }

  tabSourceEl.addEventListener('click', () => switchLeftTab('source'));
  tabOutputEl.addEventListener('click', () => switchLeftTab('output'));
  tabMemoryEl.addEventListener('click', () => switchRightTab('memory'));
  tabTraceEl.addEventListener('click', () => switchRightTab('trace'));

  // Event listeners
  exampleSelectEl.addEventListener('change', () => {
    const ex = COURSE_EXAMPLES.find((e) => e.id === exampleSelectEl.value);
    if (!ex) return;
    editorEl.value = ex.code;
    modeSelectEl.value = 'auto';
    currentMode = 'auto';
    doAssemble();
  });

  modeSelectEl.addEventListener('change', () => {
    currentMode = modeSelectEl.value as InputMode;
    doAssemble();
  });

  root.querySelector('#btn-assemble')!.addEventListener('click', doAssemble);

  root.querySelector('#btn-tick')!.addEventListener('click', () => {
    cpu.stepTick();
    renderCpu();
  });

  root.querySelector('#btn-step')!.addEventListener('click', () => {
    cpu.stepInstruction();
    renderCpu();
  });

  root.querySelector('#btn-run')!.addEventListener('click', () => {
    const res = cpu.run(10000);
    if (!res.halted) {
      diagBarEl.className = 'diag-bar has-error';
      diagBarEl.textContent = 'Run stopped at 10,000 tick safety limit (possible infinite loop).';
    }
    renderCpu();
  });

  root.querySelector('#btn-reset')!.addEventListener('click', () => {
    cpu.reset();
    renderCpu();
  });

  function renderAnnex(): void {
    annexBodyEl.innerHTML = renderAnnexContent(annexTab);
  }

  btnToggleAnnex.addEventListener('click', () => setAnnexVisible(!showAnnex));
  btnCloseAnnex.addEventListener('click', () => setAnnexVisible(false));
  annexBackdropEl.addEventListener('click', () => setAnnexVisible(false));

  const compactAnnexQuery = window.matchMedia('(max-width: 1200px)');
  compactAnnexQuery.addEventListener('change', (e) => {
    if (e.matches && showAnnex) {
      setAnnexVisible(false);
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && showAnnex && compactAnnexQuery.matches) {
      setAnnexVisible(false);
    }
  });

  const annexTabBtns = root.querySelectorAll<HTMLButtonElement>('[data-annex]');
  annexTabBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      annexTab = btn.dataset.annex as AnnexTab;
      annexTabBtns.forEach((b) => b.classList.toggle('active', b === btn));
      renderAnnex();
    });
  });

  function applyTheme(dark: boolean): void {
    darkTheme = dark;
    document.documentElement.setAttribute('data-theme', darkTheme ? 'dark' : 'light');
    btnTheme.textContent = darkTheme ? 'Light' : 'Dark';
  }

  btnTheme.addEventListener('click', () => {
    applyTheme(!darkTheme);
    try {
      localStorage.setItem('mano-theme', darkTheme ? 'dark' : 'light');
    } catch {
      // ignore storage errors
    }
  });

  systemDarkQuery.addEventListener('change', (e) => {
    let hasOverride = false;
    try {
      hasOverride = localStorage.getItem('mano-theme') !== null;
    } catch {
      hasOverride = false;
    }
    if (!hasOverride) {
      applyTheme(e.matches);
    }
  });

  const outButtons = root.querySelectorAll<HTMLButtonElement>('[data-out]');
  outButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      outputView = btn.dataset.out as OutputView;
      outButtons.forEach((b) => b.classList.toggle('btn-active', b === btn));
      renderOutput();
    });
  });

  btnCopyOut.addEventListener('click', () => {
    navigator.clipboard?.writeText(getOutputText()).catch(() => {});
    btnCopyOut.textContent = 'Copied';
    setTimeout(() => {
      btnCopyOut.textContent = 'Copy';
    }, 1000);
  });

  flagsRowEl.addEventListener('click', (e) => {
    const ioBtn = (e.target as HTMLElement).closest<HTMLButtonElement>('#btn-toggle-io');
    if (ioBtn) {
      showIo = !showIo;
      renderCpu();
      return;
    }
    const toggleBtn = (e.target as HTMLElement).closest<HTMLButtonElement>('#btn-edit-flags');
    if (toggleBtn) {
      flagsEditable = !flagsEditable;
      renderCpu();
      return;
    }
    if (!flagsEditable) return;
    const target = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-flag]');
    if (!target) return;
    const flagName = target.dataset.flag as 'E' | 'I' | 'S' | 'R' | 'IEN' | 'FGI' | 'FGO';
    const cur = cpu.getSnapshot().flags[flagName];
    cpu.setFlag(flagName, cur ? 0 : 1);
    renderCpu();
  });

  root.querySelector('#btn-send-in')!.addEventListener('click', () => {
    const byte = parseIoByte(ioByteEl.value);
    if (byte === null) {
      diagBarEl.className = 'diag-bar has-error';
      diagBarEl.textContent = `Invalid I/O byte "${ioByteEl.value}" (use hex like 41 or char like 'A').`;
      return;
    }
    cpu.sendInput(byte);
    renderCpu();
  });

  root.querySelector('#btn-set-fgo')!.addEventListener('click', () => {
    cpu.setOutputReady(true);
    renderCpu();
  });

  memFilterEl.addEventListener('input', () => {
    memFilter = memFilterEl.value;
    renderCpu();
  });

  editorEl.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      doAssemble();
    }
  });

  renderAnnex();
  doAssemble();
  void activeLeftTab;
  void activeRightTab;
}
