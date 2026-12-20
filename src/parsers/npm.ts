import {
  type ParsedLockFile,
  type ParsedDependency,
  dependencyTypes
} from '../types.js';

interface NpmLockFilePeerDependencyMeta {
  optional?: boolean;
}

interface NpmLockFilePackage {
  name: string;
  version: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, NpmLockFilePeerDependencyMeta>;
}

interface NpmLockFilePackageLink {
  resolved: string;
  link: true;
}

interface NpmLockFileLike {
  name: string;
  version: string;
  packages: Record<string, NpmLockFilePackage | NpmLockFilePackageLink>;
}

export async function parseNpm(input: string): Promise<ParsedLockFile> {
  let lockFile: NpmLockFileLike;

  try {
    lockFile = JSON.parse(input);
  } catch {
    return Promise.reject(new Error('Invalid JSON format'));
  }

  const rootPackage = lockFile.packages[''];

  if (!rootPackage) {
    throw new Error('Invalid npm lock file: missing root package');
  }

  const {packages, root, workspaces} = processPackages(lockFile.packages);

  const parsed: ParsedLockFile = {
    type: 'npm',
    packages,
    root,
    workspaces
  };

  return parsed;
}

function isPackageLink(
  pkg: NpmLockFilePackage | NpmLockFilePackageLink
): pkg is NpmLockFilePackageLink {
  return 'link' in pkg && pkg.link;
}

function isWorkspaceKey(pkgKey: string): boolean {
  return (
    pkgKey !== '' &&
    !pkgKey.startsWith('node_modules/') &&
    !pkgKey.includes('/node_modules/')
  );
}

function processPackages(
  input: Record<string, NpmLockFilePackage | NpmLockFilePackageLink>
): {
  root: ParsedDependency;
  packages: ParsedDependency[];
  workspaces: ParsedDependency[];
} {
  const packageMap: Record<string, ParsedDependency> = {};
  const linkNames: Record<string, string> = {};
  const linkKeys: Record<string, string[]> = {};
  const fileDepNames = new Set<string>();
  const inputEntries = Object.entries(input);

  for (const [pkgKey, pkg] of inputEntries) {
    if (isPackageLink(pkg)) {
      linkNames[pkg.resolved] = pkgKey.slice(
        pkgKey.lastIndexOf('node_modules/') + 'node_modules/'.length
      );
      (linkKeys[pkg.resolved] ??= []).push(pkgKey);
      continue;
    }
    for (const depType of dependencyTypes) {
      for (const [depName, spec] of Object.entries(pkg[depType] ?? {})) {
        if (spec.startsWith('file:')) {
          fileDepNames.add(depName);
        }
      }
    }
  }

  for (const [pkgKey, pkg] of inputEntries) {
    if (isPackageLink(pkg)) {
      continue;
    }
    const modulesIndex = pkgKey.lastIndexOf('node_modules/');
    let name = pkg.name ?? linkNames[pkgKey];
    if (!name && modulesIndex !== -1) {
      name = pkgKey.slice(modulesIndex + 'node_modules/'.length);
    }
    const parsedPkg: ParsedDependency = {
      name,
      version: pkg.version,
      dependencies: [],
      devDependencies: [],
      peerDependencies: [],
      optionalDependencies: []
    };
    packageMap[pkgKey] = parsedPkg;
    const aliases = linkKeys[pkgKey];
    if (aliases) {
      for (const linkKey of aliases) {
        packageMap[linkKey] = parsedPkg;
      }
    }
  }

  const root = packageMap[''];
  const packages: ParsedDependency[] = [];
  const workspaces: ParsedDependency[] = [];

  for (const [pkgKey, pkg] of inputEntries) {
    if (isPackageLink(pkg)) {
      continue;
    }

    processDependencyMap(pkg, packageMap[pkgKey], packageMap, pkgKey);

    if (pkgKey === '') {
      continue;
    }
    if (isWorkspaceKey(pkgKey) && !fileDepNames.has(linkNames[pkgKey])) {
      workspaces.push(packageMap[pkgKey]);
    } else {
      packages.push(packageMap[pkgKey]);
    }
  }

  return {packages, root, workspaces};
}

function processDependencyMap(
  pkg: NpmLockFilePackage,
  parsed: ParsedDependency,
  packageMap: Record<string, ParsedDependency>,
  parentKey: string
): void {
  for (const depType of dependencyTypes) {
    const collection = parsed[depType];
    const deps = pkg[depType];
    if (!deps) {
      continue;
    }
    for (const depName of Object.keys(deps)) {
      let currentPath = parentKey
        ? `${parentKey}/node_modules`
        : 'node_modules';
      let possiblePackage = packageMap[`${currentPath}/${depName}`];
      while (!possiblePackage) {
        const modulesIndex = currentPath.lastIndexOf('node_modules/');
        if (modulesIndex === -1) {
          break;
        }
        currentPath = currentPath.slice(
          0,
          modulesIndex + 'node_modules/'.length - 1
        );
        possiblePackage = packageMap[`${currentPath}/${depName}`];
      }
      // Workspaces exist at the root, so won't have a `node_modules/`.
      if (!possiblePackage) {
        possiblePackage = packageMap[`node_modules/${depName}`];
      }
      if (possiblePackage) {
        collection.push(possiblePackage);
      }
    }
  }
}
