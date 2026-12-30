/**
 * package-lock.json holds a checksum for each package, and `npm ci` refuses a wrong one. A replacement of words over the
 * whole repository changed one of them (TCK-2152), and no other test noticed it.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

type Lock = { version?: string; packages: Record<string, { version?: string; integrity?: string; link?: boolean }> };
const ROOT = path.join(__dirname, '..');
const read = (...p: string[]): Lock => JSON.parse(fs.readFileSync(path.join(ROOT, ...p), 'utf8'));

describe('package-lock.json', () => {
  const lock = read('package-lock.json');

  it('has the checksum of each package that is installed here in the same version', () => {
    const installed = read('node_modules', '.package-lock.json').packages;
    const same = Object.entries(lock.packages).filter(([name, p]) => name && p.integrity && installed[name]?.version === p.version);
    expect(same.length).toBeGreaterThan(100);
    expect(same.filter(([name, p]) => installed[name].integrity !== p.integrity).map(([name]) => name)).toEqual([]);
  });

  it('has whole checksums, and the version of package.json', () => {
    for (const [name, p] of Object.entries(lock.packages)) if (p.integrity) expect([name, Buffer.from(p.integrity.replace(/^sha512-/, ''), 'base64').length]).toEqual([name, 64]);
    const version = (JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { version: string }).version;
    expect([lock.version, lock.packages[''].version]).toEqual([version, version]);
  });
});
