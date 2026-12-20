import {describe, test, expect} from 'vitest';
import {parse} from '../../src/main.js';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';

const fixtureDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../fixtures'
);

describe('npm parser', () => {
  test('parse simple npm lock file', async () => {
    const input = JSON.stringify({
      name: 'example-project',
      version: '1.0.0',
      lockfileVersion: 2,
      packages: {
        '': {
          name: 'example-project',
          version: '1.0.0',
          dependencies: {}
        }
      }
    });
    const parsed = await parse(input, 'npm');
    expect(parsed).toMatchSnapshot();
  });

  test('rejects when invalid JSON', async () => {
    const input = `{invalidJson: true`;
    await expect(parse(input, 'npm')).rejects.toThrow('Invalid JSON format');
  });

  test('rejects when missing root package', async () => {
    const input = JSON.stringify({
      name: 'example-project',
      version: '1.0.0',
      lockfileVersion: 2,
      packages: {
        'node_modules/some-package': {
          name: 'some-package',
          version: '1.2.3'
        }
      }
    });
    await expect(parse(input, 'npm')).rejects.toThrow(
      'Invalid npm lock file: missing root package'
    );
  });

  test('skips package links', async () => {
    const input = JSON.stringify({
      name: 'example-project',
      version: '1.0.0',
      lockfileVersion: 2,
      packages: {
        '': {
          name: 'example-project',
          version: '1.0.0',
          dependencies: {
            'example-workspace-package': '0.0.1'
          }
        },
        'node_modules/example-workspace-package': {
          resolved: 'packages/example-workspace-package',
          link: true
        }
      }
    });
    const parsed = await parse(input, 'npm');
    expect(parsed).toMatchSnapshot();
  });

  test('parses a complex npm lock file', async () => {
    const input = await readFile(
      path.join(fixtureDir, 'package-lock.json'),
      'utf-8'
    );
    const parsed = await parse(input, 'npm');
    expect(parsed).toMatchSnapshot();
  });

  test('resolves aliased dependencies', async () => {
    const input = await readFile(
      path.join(fixtureDir, 'package-lock-alias.json'),
      'utf-8'
    );
    const parsed = await parse(input, 'npm');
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
      path.join(fixtureDir, 'package-lock-monorepo.json'),
      'utf-8'
    );
    const parsed = await parse(input, 'npm');
    const [pkgA, pkgB] = parsed.workspaces;
    expect(parsed.workspaces.map((w) => w.name)).toEqual(['pkg-a', 'pkg-b']);
    expect(pkgA.dependencies.map((d) => d.name)).toEqual([
      'pkg-b',
      'tinyglobby'
    ]);
    expect(pkgA.dependencies[0]).toBe(pkgB);
    expect(pkgB.dependencies.map((d) => d.name)).toEqual(['picocolors']);
    expect(parsed.packages.filter((p) => p.name.startsWith('pkg-'))).toEqual(
      []
    );
  });

  test('treats file: dependencies as packages, not workspaces', async () => {
    const input = await readFile(
      path.join(fixtureDir, 'package-lock-monorepo-file.json'),
      'utf-8'
    );
    const parsed = await parse(input, 'npm');
    expect(parsed.workspaces.map((w) => w.name)).toEqual(['pkg-a', 'pkg-b']);
    expect(parsed.packages.map((p) => p.name)).toEqual(['local-dir']);
    const [localDir] = parsed.packages;
    expect(parsed.root.dependencies).toEqual([localDir]);
    expect(parsed.workspaces[1].dependencies[0]).toBe(localDir);
  });
});
