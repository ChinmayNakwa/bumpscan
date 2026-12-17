import { explainFlag, targetFlags } from './flags.js';
import { reportTitle } from './headline.js';
import { allSites, type Citation, type Report, type Severity } from '../types.js';

const LEVEL: Record<Severity, 'error' | 'warning' | 'note'> = { high: 'error', medium: 'warning', low: 'note' };

function location(c: Citation) {
  return {
    physicalLocation: {
      artifactLocation: { uri: c.path.replace(/^repo\//, '') },
      region: { startLine: c.start, endLine: Math.max(c.start, c.end) },
    },
  };
}

/** SARIF 2.1.0 log; repo/ citations become locations (strip "repo/"). */
export function toSarif(report: Report): object {
  const rules = new Map<string, { id: string; name: string; shortDescription: { text: string } }>();
  const rule = (id: string, text: string) => {
    if (!rules.has(id)) rules.set(id, { id, name: id, shortDescription: { text } });
    return id;
  };
  const results: object[] = [];
  const t = report.target;
  const label = reportTitle(report);
  const add = report.mode === 'add';

  if (add) {
    for (const flag of targetFlags(report)) {
      const id = `bumpscan/flag/${flag.replace(/:.*$/, '')}`;
      rule(id, 'Deterministic registry signal on a package under install review');
      results.push({
        ruleId: id,
        level: 'warning',
        message: { text: `${t.name}@${t.to}: ${flag}${explainFlag(flag) ? `. ${explainFlag(flag)}` : ''}` },
        locations: [{ logicalLocations: [{ name: t.name, fullyQualifiedName: `${t.name}@${t.to}`, kind: 'module' }] }],
        properties: { upgrade: label, mode: 'add', flag },
      });
    }
  }
  for (const c of report.breaks) {
    if (c.status === 'dropped') continue;
    const f = c.finding;
    const ruleId = rule(`bumpscan/break/${f.change_kind}`, `Breaking change (${f.change_kind}) introduced by the upgrade`);
    results.push({
      ruleId,
      level: LEVEL[f.severity],
      message: { text: `${f.title}. ${f.old_vs_new} Fix: ${f.fix}` },
      locations: allSites(f).map(location),
      relatedLocations: f.cause.map((x, i) => ({ id: i, ...location(x), message: { text: 'cause' } })),
      properties: { status: c.status, confidence: f.confidence, upgrade: label, id: c.id, ...(f.expanded?.length ? { foundBySearch: f.expanded.length } : {}) },
    });
  }
  for (const c of report.behaviors) {
    if (c.status === 'dropped') continue;
    const f = c.finding;
    const ruleId = rule(`bumpscan/behavior/${f.capability}`, add ? `${f.capability} behavior in a package under install review` : `New ${f.capability} behavior introduced by the upgrade`);
    const sites = f.reachable_from.filter((x) => x.path.startsWith('repo/'));
    const text = `${f.title} [${f.package}]. ${f.summary}${f.in_changelog ? '' : ' Not mentioned in the changelog.'}`;
    results.push({
      ruleId,
      level: LEVEL[f.severity],
      message: { text },
      locations: sites.length
        ? sites.map(location)
        : [
            {
              logicalLocations: [
                { name: f.package, fullyQualifiedName: f.evidence[0] ? `${f.evidence[0].path}:${f.evidence[0].start}` : f.package, kind: 'module' },
              ],
            },
          ],
      relatedLocations: f.evidence.map((x, i) => ({ id: i, ...location(x), message: { text: 'evidence' } })),
      properties: { status: c.status, confidence: f.confidence, upgrade: label, ...(add ? { mode: 'add' } : {}), id: c.id, inChangelog: f.in_changelog },
    });
  }

  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: { driver: { name: 'bumpscan', version: report.tool.version, informationUri: 'https://github.com/bumpscan/bumpscan', rules: [...rules.values()] } },
        results,
      },
    ],
  };
}
