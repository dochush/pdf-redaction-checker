// Static scan of everything the project says: source, page shell, documentation and fixtures.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { findBannedWords } from './helpers/banned-words';

const root = fileURLToPath(new URL('../', import.meta.url));

function walk(directory: string, out: string[] = []): string[] {
  if (!existsSync(directory)) return out;
  for (const entry of readdirSync(directory)) {
    const full = path.join(directory, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

// LICENSE and THIRD-PARTY-NOTICES.md reproduce third-party texts verbatim and are not our wording.
const files = [
  ...walk(path.join(root, 'src')),
  ...walk(path.join(root, 'schema')),
  ...walk(path.join(root, 'scripts')),
  ...walk(path.join(root, '.github')),
  path.join(root, 'index.html'),
  path.join(root, 'package.json'),
  path.join(root, 'README.md'),
  path.join(root, 'CHANGELOG.md'),
  path.join(root, 'SECURITY.md'),
  path.join(root, 'CONTRIBUTING.md'),
  path.join(root, 'NOTICE'),
  path.join(root, 'fixtures', 'README.md'),
  path.join(root, 'fixtures', 'build.mjs'),
].filter((file) => {
  // Stylesheets carry no wording; "100%" there is a length, not a claim.
  if (file.endsWith('.css')) return false;
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
});

describe('forbidden wording', () => {
  it('scans a meaningful set of files', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  for (const file of files) {
    it(path.relative(root, file), () => {
      const hits = findBannedWords(readFileSync(file, 'utf8'));
      expect(hits, `${path.relative(root, file)} uses: ${hits.join(', ')}`).toEqual([]);
    });
  }
});
