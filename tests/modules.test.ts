/** @vitest-environment node */
import { expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';

const ROOT = process.cwd();
const OWN = /^app\/(lib\/books|api\/books|audiobook)\/|^app\/components\/AudiobookView\.tsx$/;

it('keeps the core free of audiobook code', () => {
  const offenders = readdirSync(join(ROOT, 'app'), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && /\.tsx?$/.test(f.name))
    .map((f) => relative(ROOT, join(f.parentPath, f.name)))
    .filter((path) => !OWN.test(path))
    .filter((path) => /(from|import\()\s*['"][^'"]*(\/books\/|AudiobookView)/.test(readFileSync(join(ROOT, path), 'utf8')));
  expect(offenders).toEqual([]);
});
