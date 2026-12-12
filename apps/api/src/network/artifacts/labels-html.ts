import type { LabelRow } from '../hardware/labels';
import { xml } from './svg-wiring';

/** Printable label sheet (no scripts). */
export function renderLabelsHtml(rows: LabelRow[], portLabels: string[]): string {
  const cells = rows.map((r) => `<div class="l"><b>${xml(r.code)}</b><div>${xml(r.text)}</div><div>${xml(r.vlan)}</div><div>${xml(r.operator)}</div></div>`).join('\n');
  const ports = portLabels.map((p) => `<div class="p">${xml(p)}</div>`).join('\n');
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"><title>Cable and port labels</title>',
    '<style>body{font-family:Arial,Helvetica,sans-serif;margin:12mm}.g{display:grid;grid-template-columns:repeat(3,1fr);gap:4mm}',
    '.l{border:1px solid #000;padding:3mm;font-size:11pt;break-inside:avoid}.l b{font-size:16pt}.p{border:1px dashed #555;padding:2mm;font-size:10pt;break-inside:avoid}',
    '@media print{body{margin:6mm}}</style></head><body>',
    '<h2>Cable labels</h2>',
    `<div class="g">${cells}</div>`,
    '<h2>Port labels</h2>',
    `<div class="g">${ports}</div>`,
    '</body></html>',
    '',
  ].join('\n');
}
