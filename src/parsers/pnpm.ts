import {
  type ParsedLockFile,
  type ParsedDependency,
  dependencyTypes,
  type DependencyType
} from '../types.js';
import {createYamlPairReader} from '../line-reader.js';

export async function parsePnpm(input: string): Promise<ParsedLockFile> {
  const packageMap: Record<string, ParsedDependency> = {};
  const linkMap: Record<string, ParsedDependency> = {};
  const importerPaths = new Set<string>();
  const specifiers: Record<string, string> = {};
  const linkDependencies: Array<{
    linkPath: string;
    packageName: string;
    depKey: string;
  }> = [];
  const pairReader = createYamlPairReader(input);
  const root: ParsedDependency = {
    name: 'root',
    version: '',
    dependencies: [],
    devDependencies: [],
    optionalDependencies: [],
    peerDependencies: []
  };

  for (const pair of pairReader) {
    if (pair.path.length === 1 && pair.path[0] === 'importers') {
      if (pair.key !== '.') {
        importerPaths.add(pair.key);
        getOrCreateLink(linkMap, pair.key);
      }
    } else if (pair.path.length === 4 && pair.path[0] === 'importers') {
      const [, importerPath, dependencyType, packageName] = pair.path;
      const key = pair.key;
      const depKey = `${importerPath}\0${dependencyType}\0${packageName}`;

      if (key === 'specifier' && pair.value) {
        specifiers[depKey] = pair.value;
      } else if (key === 'version' && pair.value) {
        // TODO: decide if we want to support injected workspace dependencies
        if (
          pair.value.startsWith('file:') &&
          specifiers[depKey]?.startsWith('workspace:')
        ) {
          continue;
        }
        const importer =
          importerPath === '.' ? root : getOrCreateLink(linkMap, importerPath);
        let currentPackage: ParsedDependency;
        if (pair.value.startsWith('link:')) {
          const linkPath = resolveLinkPath(
            importerPath,
            pair.value.slice('link:'.length)
          );
          currentPackage = getOrCreateLink(linkMap, linkPath);
          linkDependencies.push({linkPath, packageName, depKey});
        } else {
          currentPackage = getOrCreateDependency(
            packageMap,
            packageName,
            pair.value
          );
        }
        tryAddDependency(importer, dependencyType, currentPackage);
      }
    } else if (pair.path.length === 3 && pair.path[0] === 'snapshots') {
      const [, mapKey, dependencyType] = pair.path;
      // TODO: decide if we want to support injected workspace dependencies
      if (
        isInjectedWorkspace(
          mapKey.slice(mapKey.indexOf('@', 1) + 1),
          importerPaths
        ) ||
        (pair.value && isInjectedWorkspace(pair.value, importerPaths))
      ) {
        continue;
      }
      const currentPackage = getOrCreatePackage(packageMap, mapKey);
      const depPackage = getOrCreateDependency(
        packageMap,
        pair.key,
        pair.value
      );
      tryAddDependency(currentPackage, dependencyType, depPackage);
    }
  }

  for (const {linkPath, packageName, depKey} of linkDependencies) {
    const pkg = linkMap[linkPath];
    const workspaceName = getWorkspaceName(specifiers[depKey], packageName);
    if (workspaceName) {
      pkg.name = workspaceName;
    } else if (
      !importerPaths.has(linkPath) ||
      !specifiers[depKey]?.includes(':')
    ) {
      pkg.name = packageName;
    }
  }

  const packages = Object.values(packageMap);
  const workspaces = [...importerPaths].map((linkPath) => linkMap[linkPath]);

  for (const [linkPath, pkg] of Object.entries(linkMap)) {
    if (!importerPaths.has(linkPath)) {
      packages.push(pkg);
    }
  }

  return {
    type: 'pnpm',
    packages,
    root,
    workspaces
  };
}

function getOrCreateLink(
  linkMap: Record<string, ParsedDependency>,
  linkPath: string
): ParsedDependency {
  let pkg = linkMap[linkPath];
  if (!pkg) {
    pkg = {
      name: linkPath,
      version: '',
      dependencies: [],
      devDependencies: [],
      optionalDependencies: [],
      peerDependencies: []
    };
    linkMap[linkPath] = pkg;
  }
  return pkg;
}

/**
 * Determines package name of a workspace dependency.
 * e.g. `workspace:*` becomes the name, `workspace:foo@` becomes `foo`.
 */
function getWorkspaceName(
  specifier: string | undefined,
  depName: string
): string | undefined {
  if (!specifier?.startsWith('workspace:')) {
    return undefined;
  }
  const range = specifier.slice('workspace:'.length);
  const aliasIndex = range.indexOf('@', 1);
  if (aliasIndex !== -1) {
    return range.slice(0, aliasIndex);
  }
  if (range.startsWith('.') || range.startsWith('/')) {
    return undefined;
  }
  return depName;
}

/**
 * Determines if a version key is an injected workspace package.
 */
function isInjectedWorkspace(
  versionKey: string,
  importerPaths: Set<string>
): boolean {
  const version = computeVersionForVersionKey(versionKey);
  return (
    version.startsWith('file:') &&
    importerPaths.has(version.slice('file:'.length))
  );
}

/**
 * Tries to resolve the path of a `link`, e.g. `link: ../foo`
 */
function resolveLinkPath(importerPath: string, linkPath: string): string {
  const segments = importerPath === '.' ? [] : importerPath.split('/');
  for (const segment of linkPath.split('/')) {
    if (segment === '..' && segments.length > 0 && segments.at(-1) !== '..') {
      segments.pop();
    } else if (segment === '..') {
      segments.push(segment);
    } else if (segment !== '.' && segment !== '') {
      segments.push(segment);
    }
  }
  return segments.join('/');
}

function getOrCreateDependency(
  packageMap: Record<string, ParsedDependency>,
  depName: string,
  versionKey: string | null
): ParsedDependency {
  if (versionKey && isAliasedVersionKey(versionKey)) {
    return getOrCreatePackage(packageMap, versionKey);
  }
  return getOrCreatePackage(
    packageMap,
    `${depName}@${versionKey}`,
    depName,
    versionKey ?? undefined
  );
}

function isAliasedVersionKey(versionKey: string): boolean {
  const version = computeVersionForVersionKey(versionKey);
  const separatorIndex = version.indexOf('@', 1);
  return (
    separatorIndex !== -1 && !version.slice(0, separatorIndex).includes(':')
  );
}

function getOrCreatePackage(
  packageMap: Record<string, ParsedDependency>,
  mapKey: string,
  name?: string,
  versionKey?: string
): ParsedDependency {
  let pkg = packageMap[mapKey];
  const versionSeparator = mapKey.indexOf('@', 1);
  if (!versionKey) {
    versionKey = mapKey.slice(versionSeparator + 1);
  }
  if (!name) {
    name = mapKey.slice(0, versionSeparator);
  }
  if (!pkg) {
    const version = computeVersionForVersionKey(versionKey);
    pkg = {
      name,
      version,
      dependencies: [],
      devDependencies: [],
      optionalDependencies: [],
      peerDependencies: []
    };
    packageMap[mapKey] = pkg;
  }
  return pkg;
}

function tryAddDependency(
  pkg: ParsedDependency,
  dependencyType: string,
  depPackage: ParsedDependency
): void {
  // oxlint-disable-next-line no-unsafe-type-assertion
  const key = dependencyType as DependencyType;
  if (dependencyTypes.includes(key)) {
    pkg[key].push(depPackage);
  }
}

function computeVersionForVersionKey(versionKey: string): string {
  const versionKeyParens = versionKey.indexOf('(');
  return versionKeyParens !== -1
    ? versionKey.slice(0, versionKeyParens)
    : versionKey;
}
