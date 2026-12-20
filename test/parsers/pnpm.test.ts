import {describe, test, expect} from 'vitest';
import {parse} from '../../src/main.js';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';

const fixtureDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../fixtures'
);

describe('pnpm parser', () => {
  test('parse simple pnpm lock file', async () => {
    const input = `
lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:
  .:
    dependencies:
      some-package:
        version: 1.2.3
        specifier: ^1.2.3

packages:
  'some-package@1.2.3':
    resolution:
      {
        integrity: sha512-abc123...
      }
    engines:
      node: '>=12'
`;
    const parsed = await parse(input, 'pnpm');
    expect(parsed).toMatchSnapshot();
  });

  test('parses a complex pnpm lock file', async () => {
    const input = await readFile(
      path.join(fixtureDir, 'pnpm-lock.yaml'),
      'utf-8'
    );
    const parsed = await parse(input, 'pnpm');
    expect(parsed).toMatchSnapshot();
  });

  test('resolves aliased dependencies', async () => {
    const input = await readFile(
      path.join(fixtureDir, 'pnpm-lock-alias.yaml'),
      'utf-8'
    );
    const parsed = await parse(input, 'pnpm');
    const rootDeps = parsed.root.dependencies.map(
      (d) => `${d.name}@${d.version}`
    );
    expect(rootDeps).toEqual(['tinyglobby@0.2.17', 'tinyexec@1.4.0']);
    const tinyglobby = parsed.root.dependencies.find(
      (d) => d.name === 'tinyglobby'
    )!;
    expect(tinyglobby.dependencies.map((d) => d.name)).toEqual([
      'fdir',
      'picomatch'
    ]);
  });

  test('collects workspaces separately from packages', async () => {
    const input = await readFile(
      path.join(fixtureDir, 'pnpm-lock-monorepo.yaml'),
      'utf-8'
    );
    const parsed = await parse(input, 'pnpm');
    const [pkgA, pkgB] = parsed.workspaces;
    // pkg-a has no dependents, so only its importer path is known
    expect(parsed.workspaces.map((w) => w.name)).toEqual([
      'packages/pkg-a',
      'pkg-b'
    ]);
    expect(pkgA.dependencies.map((d) => d.name)).toEqual([
      'pkg-b',
      'tinyglobby'
    ]);
    expect(pkgA.dependencies[0]).toBe(pkgB);
    expect(pkgB.dependencies.map((d) => d.name)).toEqual(['picocolors']);
    expect(parsed.packages.filter((p) => p.name.includes('pkg-'))).toEqual([]);
  });

  test('names workspaces from their specifier rather than aliases', async () => {
    const input = await readFile(
      path.join(fixtureDir, 'pnpm-lock-monorepo-alias.yaml'),
      'utf-8'
    );
    const parsed = await parse(input, 'pnpm');
    const [pkgA, pkgB, pkgC] = parsed.workspaces;
    expect(parsed.workspaces.map((w) => w.name)).toEqual([
      'packages/pkg-a',
      'pkg-b',
      '@scope/pkg-c'
    ]);
    expect(parsed.root.dependencies).toEqual([pkgB]);
    expect(pkgA.dependencies[0]).toBe(pkgC);
    expect(pkgA.dependencies[1]).toBe(pkgB);
    expect(parsed.packages).toEqual([]);
  });

  test('skips injected workspace dependencies', async () => {
    const input = await readFile(
      path.join(fixtureDir, 'pnpm-lock-monorepo-injected.yaml'),
      'utf-8'
    );
    const parsed = await parse(input, 'pnpm');
    const [pkgA, pkgB] = parsed.workspaces;
    const [localDir] = parsed.packages;
    expect(parsed.workspaces.map((w) => w.name)).toEqual([
      'packages/pkg-a',
      'packages/pkg-b'
    ]);
    expect(parsed.packages.map((p) => p.name)).toEqual(['local-dir']);
    expect(parsed.root.dependencies).toEqual([localDir]);
    expect(pkgA.dependencies).toEqual([]);
    expect(pkgB.dependencies[0]).toBe(localDir);
  });

  test('names workspaces linked via a semver specifier', async () => {
    const input = await readFile(
      path.join(fixtureDir, 'pnpm-lock-monorepo-semver.yaml'),
      'utf-8'
    );
    const parsed = await parse(input, 'pnpm');
    const [pkgA, pkgB] = parsed.workspaces;
    expect(parsed.workspaces.map((w) => w.name)).toEqual([
      'packages/pkg-a',
      'pkg-b'
    ]);
    expect(parsed.root.dependencies).toEqual([pkgB]);
    expect(pkgA.dependencies).toEqual([pkgB]);
    expect(parsed.packages).toEqual([]);
  });
});
