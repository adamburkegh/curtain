/**
 * notlob ~on-build hook: puts the assembled playbill into its template as
 * an inline script and writes a self-contained index.html to the output
 * directory. The manifest is specified by notlob's
 * schema/build_manifest.json.
 */

import * as fs from 'fs';
import * as path from 'path';
import ts from 'typescript';

const PLACEHOLDER = '<!-- PLAYBILL_SCRIPT -->';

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
  const script = `<script type="module">\n${embedded(outputText)}</script>`;
  const page = path.join(manifest.output_dir, 'index.html');
  // A function, so that a $ in the script is not read as a pattern.
  fs.writeFileSync(page, html.replace(PLACEHOLDER, () => script), 'utf8');
  console.log(`build-page: wrote ${page}`);
}
