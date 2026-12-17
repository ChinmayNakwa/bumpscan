import { normalizePypiName } from './spec.js';

/** Parsers for dependency manifests and lockfiles. Pure functions over file text; nothing is executed. */

export function parseJson(text: string | undefined): any {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// ---------- npm ----------

export const NPM_DEP_KEYS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;

/** Top-level installed versions from package-lock.json (v2/v3 `packages`, v1 `dependencies`). */
export function lockVersions(lock: any, prefix: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!lock) return out;
  if (lock.packages && typeof lock.packages === 'object') {
    const top = `${prefix}node_modules/`;
    for (const [k, v] of Object.entries<any>(lock.packages)) {
      if (!k.startsWith(top)) continue;
      const name = k.slice(top.length);
      if (name.includes('node_modules/') || !v?.version) continue;
      out.set(name, v.version);
    }
  } else if (lock.dependencies && prefix === '') {
    for (const [name, v] of Object.entries<any>(lock.dependencies)) if (v?.version) out.set(name, v.version);
  }
  return out;
}

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** pnpm-lock.yaml: version of `name` from the importers/packages sections (best effort, regex only). */
export function pnpmLockVersion(text: string | undefined, name: string): string | undefined {
  if (!text) return undefined;
  const n = escRe(name);
  // v6+/v9 importer entry:   name:\n  specifier: ^1\n  version: 1.2.3(peer...)
  const imp = new RegExp(`^\\s+'?${n}'?:\\s*\\n\\s+specifier:[^\\n]*\\n\\s+version:\\s*'?([^\\s'(]+)`, 'm').exec(text);
  if (imp) return imp[1];
  // v5 packages key: /name/1.2.3:   v6+ packages key: /name@1.2.3: or name@1.2.3:
  const key = new RegExp(`^\\s+'?/?${n}(?:@|/)(\\d[^\\s:'(_]*)`, 'm').exec(text);
  return key?.[1];
}

/** yarn.lock (classic and berry): version of the first block that resolves `name`. */
export function yarnLockVersion(text: string | undefined, name: string): string | undefined {
  if (!text) return undefined;
  const n = escRe(name);
  const re = new RegExp(`^"?${n}@[^\\n]*:\\s*\\n(?:[ \\t]+[^\\n]*\\n)*?[ \\t]+version:?\\s+"?([^"\\s]+)"?`, 'm');
  return re.exec(text)?.[1];
}

// ---------- PyPI ----------

/** `name==1.2.3` pins; ignores comments, options, extras and markers. */
export function parseRequirements(text: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of (text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, '').trim();
    if (!line || line.startsWith('-')) continue;
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*===?\s*([A-Za-z0-9._!+*-]+)/.exec(line);
    if (m) out.set(normalizePypiName(m[1]), m[2]);
  }
  return out;
}

/** Every requirement name in a requirements file, with its `==` pin or other specifier ('' if none). */
export function parseRequirementDecls(text: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of (text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, '').trim();
    if (!line || line.startsWith('-') || /^(git\+|https?:|file:|\.|\/)/.test(line)) continue;
    const d = parseRequirementString(line);
    if (d) out.set(d.name, d.version);
  }
  return out;
}

/** PEP 508 string -> normalized name and declared version (the pin for ==, else the specifier text, else ''). */
export function parseRequirementString(s: string): { name: string; version: string } | undefined {
  const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*([^;@]*)/.exec(s);
  if (!m) return undefined;
  const spec = m[2].trim().replace(/\s+/g, '');
  const pin = /^===?([A-Za-z0-9._!+*-]+)$/.exec(spec);
  return { name: normalizePypiName(m[1]), version: pin ? pin[1] : spec };
}

/** `[[package]]` blocks with name/version, as in uv.lock and poetry.lock. */
export function parseTomlPackages(text: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!text) return out;
  for (const block of text.split(/^\[\[package\]\]\s*$/m).slice(1)) {
    const head = block.split(/^\[/m)[0];
    const name = /^name\s*=\s*["']([^"']+)["']/m.exec(head)?.[1];
    const version = /^version\s*=\s*["']([^"']+)["']/m.exec(head)?.[1];
    if (name && version) out.set(normalizePypiName(name), version);
  }
  return out;
}

/** Quoted strings of a TOML array starting at text[from] === '['; returns them and the index after ']'. */
function readArray(text: string, from: number): { items: string[]; end: number } {
  const items: string[] = [];
  let i = from + 1;
  while (i < text.length && text[i] !== ']') {
    const c = text[i];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' && c === '"' ? 2 : 1;
      items.push(text.slice(i + 1, j));
      i = j + 1;
    } else if (c === '#') {
      while (i < text.length && text[i] !== '\n') i++;
    } else i++;
  }
  return { items, end: i + 1 };
}

/**
 * Direct dependencies declared in pyproject.toml: PEP 621 (`[project] dependencies`, optional-dependencies,
 * `[dependency-groups]`) and Poetry tables. name (normalized) -> declared version ('' if unconstrained).
 */
export function parsePyprojectDeps(text: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!text) return out;
  const parts = text.split(/^\[(\[?)([^\]\n]+)\]\]?\s*$/m); // [pre, dbl1, name1, body1, ...]; dbl = '[' for [[array tables]]
  const addReqs = (items: string[]) => {
    for (const s of items) {
      const d = parseRequirementString(s);
      if (d && !out.has(d.name)) out.set(d.name, d.version);
    }
  };
  const arrays = (body: string, only?: string) => {
    const re = /^\s*([A-Za-z0-9_."'-]+)\s*=\s*\[/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(body))) {
      const { items, end } = readArray(body, m.index + m[0].length - 1);
      re.lastIndex = end;
      if (!only || m[1] === only) addReqs(items.filter((x) => typeof x === 'string'));
    }
  };
  for (let i = 1; i < parts.length; i += 3) {
    if (parts[i]) continue; // [[array.of.tables]] ends the previous section and is never a dependency section
    const section = parts[i + 1].trim();
    const body = parts[i + 2] ?? '';
    if (section === 'project') arrays(body, 'dependencies');
    else if (section === 'project.optional-dependencies' || section === 'dependency-groups') arrays(body);
    else if (/^tool\.poetry\.(group\.[^.]+\.)?(dev-)?dependencies$/.test(section)) {
      for (const m of body.matchAll(/^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*=\s*(.*)$/gm)) {
        if (m[1].toLowerCase() === 'python') continue;
        const v = /^\s*["']([^"']*)["']/.exec(m[2])?.[1] ?? /version\s*=\s*["']([^"']*)["']/.exec(m[2])?.[1] ?? '';
        const pin = /^==\s*(.+)$/.exec(v);
        const key = normalizePypiName(m[1]);
        if (!out.has(key)) out.set(key, pin ? pin[1].trim() : v === '*' ? '' : v);
      }
    }
  }
  // PEP 621 dependencies written at the top of an inline-less file with no [project] header are not valid; ignore.
  return out;
}
