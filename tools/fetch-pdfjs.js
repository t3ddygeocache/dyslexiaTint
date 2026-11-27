#!/usr/bin/env node
/* One-time copy of a pinned PDF.js release into viewer/lib. Not a build step: after this,
   the extension is self-contained and loads no remote code.  Needs Node 16.7+, npm, tar. */
const { execSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');

const VERSION = '4.10.38';
const dest = path.resolve(__dirname, '..', 'viewer', 'lib');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfjs-'));

console.log(`Fetching pdfjs-dist@${VERSION} ...`);
execSync(`npm pack pdfjs-dist@${VERSION} --silent`, { cwd: tmp, stdio: 'inherit' });
const tgz = fs.readdirSync(tmp).find((f) => f.endsWith('.tgz'));
execSync(`tar -xzf "${tgz}"`, { cwd: tmp, stdio: 'inherit' });

const pkg = path.join(tmp, 'package');
fs.rmSync(dest, { recursive: true, force: true });
fs.mkdirSync(dest, { recursive: true });
const copy = (from, to, optional) => {
  const src = path.join(pkg, from);
  if (!fs.existsSync(src)) { if (optional) return; throw new Error('Missing in package: ' + from); }
  fs.cpSync(src, path.join(dest, to), { recursive: true });
};
copy('build/pdf.min.mjs', 'pdf.min.mjs');
copy('build/pdf.worker.min.mjs', 'pdf.worker.min.mjs');
copy('web/pdf_viewer.mjs', 'pdf_viewer.mjs');
copy('web/pdf_viewer.css', 'pdf_viewer.css');
copy('web/images', 'images', true);
copy('cmaps', 'cmaps');
copy('standard_fonts', 'standard_fonts');
copy('wasm', 'wasm', true);
copy('iccs', 'iccs', true);
copy('LICENSE', 'LICENSE');
fs.writeFileSync(path.join(dest, 'VERSION.txt'), `pdfjs-dist ${VERSION}\n`);
fs.rmSync(tmp, { recursive: true, force: true });
console.log('Done -> viewer/lib/');
