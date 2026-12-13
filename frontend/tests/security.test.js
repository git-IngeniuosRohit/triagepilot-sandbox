import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const frontendRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const distRoot = path.join(frontendRoot, 'dist');

function walk(directory) {
  return readdirSync(directory).flatMap((entry) => {
    const fullPath = path.join(directory, entry);
    return statSync(fullPath).isDirectory() ? walk(fullPath) : [fullPath];
  });
}

test(
  'production bundle contains no backend secret names or credential patterns',
  { skip: existsSync(distRoot) ? false : 'run npm run build first' },
  () => {
    const bundleFiles = walk(distRoot).filter((file) =>
      /\.(?:js|css|html|map)$/.test(file),
    );
    assert.ok(bundleFiles.length > 0, 'Expected production bundle files');

    const bundle = bundleFiles.map((file) => readFileSync(file, 'utf8')).join('\n');
    assert.equal(bundle.includes('GEMINI_API_KEY'), false);
    assert.equal(bundle.includes('GEMINI_BACKUP_API_KEY'), false);
    assert.equal(bundle.includes('GITHUB_TOKEN'), false);
    assert.equal(/AIza[0-9A-Za-z_-]{10,}/.test(bundle), false);
    assert.equal(/gh[pousr]_[A-Za-z0-9_]{8,}/.test(bundle), false);
    assert.equal(/github_pat_[A-Za-z0-9_]{8,}/.test(bundle), false);
  },
);
