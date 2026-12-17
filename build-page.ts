/**
 * notlob ~on-build hook: puts the assembled playbill into its template as
 * an inline script and writes a self-contained index.html to the output
 * directory. The manifest is specified by notlob's
 * schema/build_manifest.json.
 *
 * It also reads the Thackerypedia's entries out of notlob's name-graph
 * (schema/name_graph.json) and writes them into the script in place of
 * a marker. That part is a spike: see thackerypedia.lob.
 */

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import ts from 'typescript';

const PLACEHOLDER = '<!-- PLAYBILL_SCRIPT -->';
const ENCYCLOPEDIA = 'thackerypedia/';
const ENTRIES_MARKER = '\'__THACKERYPEDIA__\'';
const REQUIRED_FACETS = ['Flavour', 'Gloss'];

interface Manifest {
  readonly version: number;
  readonly entry_points: readonly string[];
  readonly externals: readonly string[];
  readonly project_root: string;
  readonly output_dir: string;
}

const manifest: Manifest = JSON.parse(
  fs.readFileSync(process.argv[2], 'utf8'),
);
if (manifest.version !== 1) {
  throw new Error(`build-page: unknown manifest ${manifest.version}`);
}

/** Replaces each plate's path in the source with the plate itself. */
function embedded(source: string): string {
  const plates = manifest.externals.filter(p => p.endsWith('.jpg'));
  const result = plates.reduce((text, file) => {
    const name = path.relative(manifest.project_root, file)
      .split(path.sep).join('/');
    const data = fs.readFileSync(file).toString('base64');
    return text.split(`'${name}'`).join(`'data:image/jpeg;base64,${data}'`);
  }, source);
  const left = result.match(/'data\/plates\/[^']+\.jpg'/);
  if (left) {
    throw new Error(`build-page: ${left[0]} is not declared ~external`);
  }
  return result;
}

interface GraphNode {
  readonly address: string;
  readonly kind: string;
  readonly name?: string;
  readonly start_line?: number;
  readonly body?: string;
}

interface GraphEdge {
  readonly source: string;
  readonly target: string;
  readonly kind: string;
}

interface Graph {
  readonly version: number;
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
}

type Entries = Record<string, Record<string, string[]>>;

/** The whole project's name-graph, with every node's written lines. */
function readGraph(): Graph {
  const output = execFileSync(
    'notlob', ['graph', '--level', 'full', '--format', 'json'],
    { cwd: manifest.project_root, encoding: 'utf8', maxBuffer: 1 << 26 },
  );
  const graph: Graph = JSON.parse(output);
  if (graph.version !== 2) {
    throw new Error(`build-page: unknown name-graph ${graph.version}`);
  }
  return graph;
}

/**
 * Each entry module's facets: its headings, and under each the text of
 * its paragraphs in order, with the source's line breaks undone.
 */
function readEntries(graph: Graph): Entries {
  const nodes = new Map(graph.nodes.map(node => [node.address, node]));
  const contains = new Map<string, GraphNode[]>();
  for (const edge of graph.edges) {
    const child = nodes.get(edge.target);
    if (edge.kind !== 'CONTAINS' || child === undefined) continue;
    contains.set(edge.source, [...contains.get(edge.source) ?? [], child]);
  }
  const children = (address: string, kind: string): GraphNode[] =>
    (contains.get(address) ?? [])
      .filter(node => node.kind === kind)
      .sort((a, b) => (a.start_line ?? 0) - (b.start_line ?? 0));
  const entries: Entries = {};
  for (const module of graph.nodes) {
    if (module.kind !== 'MODULE') continue;
    if (!module.address.startsWith(ENCYCLOPEDIA)) continue;
    const facets: Record<string, string[]> = {};
    for (const heading of children(module.address, 'SUBHEADING')) {
      facets[heading.name ?? heading.address] = children(
        heading.address, 'PROSE',
      ).map(paragraph => (paragraph.body ?? '').split('\n').join(' '));
    }
    entries[module.address] = facets;
  }
  return entries;
}

/**
 * Claims about the prose that notlob cannot yet make: every entry has the
 * facets a card needs, and no notlob markup reaches the player.
 */
function faults(entries: Entries): string[] {
  return Object.entries(entries).flatMap(([address, facets]) => [
    ...REQUIRED_FACETS
      .filter(facet => facets[facet] === undefined)
      .map(facet => `${address} has no ${facet}`),
    ...Object.entries(facets)
      .filter(([, text]) => text.some(line => /#\p{Lu}|\b_\S/u.test(line)))
      .map(([facet]) => `${address}#${facet} holds notlob markup`),
  ]);
}

/** Writes the entries into the script in place of its one marker. */
function withEntries(source: string, entries: Entries): string {
  const parts = source.split(ENTRIES_MARKER);
  if (parts.length !== 2) {
    throw new Error(`build-page: expected one ${ENTRIES_MARKER} in the`
      + ` playbill, found ${parts.length - 1}`);
  }
  return parts.join(JSON.stringify(JSON.stringify(entries)));
}

const entry = manifest.entry_points.find(
  p => path.basename(p) === 'playbill.ts',
);

// A single-module build may not include the playbill; that is no failure.
if (entry === undefined) {
  console.log('build-page: no playbill in this build, nothing to do');
} else {
  const template = manifest.externals.find(
    p => path.basename(p) === 'playbill.html.tmpl',
  );
  if (template === undefined) {
    throw new Error('build-page: playbill.html.tmpl is not declared');
  }
  const html = fs.readFileSync(template, 'utf8');
  if (!html.includes(PLACEHOLDER)) {
    throw new Error(`build-page: template lacks ${PLACEHOLDER}`);
  }

  const { outputText } = ts.transpileModule(fs.readFileSync(entry, 'utf8'), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ES2020,
    },
  });
  const entries = readEntries(readGraph());
  const wrong = faults(entries);
  if (wrong.length > 0) {
    throw new Error(`build-page: the Thackerypedia has faults:\n`
      + wrong.join('\n'));
  }
  console.log(`build-page: ${Object.keys(entries).length} entries read`);
  const filled = withEntries(embedded(outputText), entries);
  const script = `<script type="module">\n${filled}</script>`;
  const page = path.join(manifest.output_dir, 'index.html');
  // A function, so that a $ in the script is not read as a pattern.
  fs.writeFileSync(page, html.replace(PLACEHOLDER, () => script), 'utf8');
  console.log(`build-page: wrote ${page}`);
}
