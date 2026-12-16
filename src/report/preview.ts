import { mkdir, readFile, writeFile } from 'node:fs/promises';
import type { Report } from '../types.js';
import { renderHtml } from './html.js';
import { formatTerminal } from './terminal.js';

const input = process.argv[2] ?? 'examples/sample-report.json';
const outDir = process.argv[3] ?? 'out/sample';
const report = JSON.parse(await readFile(input, 'utf8')) as Report;
await mkdir(outDir, { recursive: true });
await writeFile(`${outDir}/report.html`, await renderHtml(report));
console.log(formatTerminal(report));
console.log(`wrote ${outDir}/report.html`);
