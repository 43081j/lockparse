import {
  type ParsedLockFile,
  type ParsedDependency,
  dependencyTypes
} from '../types.js';

interface BunDependencyInfo {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

interface BunLockFileWorkspace extends BunDependencyInfo {
  name?: string;
  version?: string;
}

type BunLockFilePackage = [
  versionKey: string,
  _unknown: string,
  packageInfo: BunDependencyInfo,
  hash: string
];

type BunLockFileWorkspacePackage = [versionKey: string];

type BunLockFilePackageEntry = BunLockFilePackage | BunLockFileWorkspacePackage;

interface BunLockFileLike {
  workspaces?: Record<string, BunLockFileWorkspace>;
  packages: Record<string, BunLockFilePackageEntry>;
}

const trailingCommaRegex = /,(?=\s+[}\]])/g;

export async function parseBun(input: string): Promise<ParsedLockFile> {
  let lockFile: BunLockFileLike;

  try {
    // Bun lock files are JavaScript because the Bun devs like trailing commas
    const withoutTrailing = input.replaceAll(trailingCommaRegex, '');
    lockFile = JSON.parse(withoutTrailing);
  } catch {
    return Promise.reject(new Error('Invalid JSON format'));
  }

  const workspaceInfo = lockFile.workspaces;

  if (!workspaceInfo?.['']) {
    throw new Error('Invalid bun lock file: missing root package');
  }

  const {packages, root, workspaces} = processPackages(
    workspaceInfo,
    lockFile.packages
  );

  const parsed: ParsedLockFile = {
    type: 'bun',
    packages,
    root,
    workspaces
  };

  return parsed;
}

function processPackages(
  workspaceInfo: Record<string, BunLockFileWorkspace>,
  input: Record<string, BunLockFilePackageEntry>
): {
  root: ParsedDependency;
  packages: ParsedDependency[];
  workspaces: ParsedDependency[];
} {
  const packageMap: Record<string, ParsedDependency> = {};
  const workspaceMap: Record<string, ParsedDependency> = {};
  const root: ParsedDependency = {
    name: 'root',
    version: '',
    dependencies: [],
    devDependencies: [],
    optionalDependencies: [],
    peerDependencies: []
  };

  for (const [workspacePath, workspace] of Object.entries(workspaceInfo)) {
    if (workspacePath === '') {
      continue;
    }
    workspaceMap[workspacePath] = {
      name: workspace.name ?? workspacePath,
      version: workspace.version ?? '',
      dependencies: [],
      devDependencies: [],
      peerDependencies: [],
      optionalDependencies: []
    };
  }

  const workspacePackageKeys = new Set<string>();

  for (const [pkgKey, pkgInfo] of Object.entries(input)) {
    const [versionKey] = pkgInfo;
    const versionIndex = versionKey.indexOf('@', 1);
    const version = versionKey.slice(versionIndex + 1);
    const name = versionKey.slice(0, versionIndex);
    if (version.startsWith('workspace:')) {
      const workspace = workspaceMap[version.slice('workspace:'.length)];
      if (workspace) {
        packageMap[pkgKey] = workspace;
        workspacePackageKeys.add(pkgKey);
        continue;
      }
    }
    packageMap[pkgKey] = {
      name,
      version,
      dependencies: [],
      devDependencies: [],
      peerDependencies: [],
      optionalDependencies: []
    };
  }

  for (const [pkgKey, pkgInfo] of Object.entries(input)) {
    const [, , packageInfo] = pkgInfo;

    // probably a workspace entry, which doesn't have dependency info
    if (!packageInfo) {
      continue;
    }

    const pkg = packageMap[pkgKey];
    processDependencies(packageInfo, pkg, packageMap, pkgKey);
  }

  for (const [workspacePath, workspace] of Object.entries(workspaceMap)) {
    processDependencies(
      workspaceInfo[workspacePath],
      workspace,
      packageMap,
      workspace.name
    );
  }

  processDependencies(workspaceInfo[''], root, packageMap);

  const packages = Object.entries(packageMap)
    .filter(([pkgKey]) => !workspacePackageKeys.has(pkgKey))
    .map(([, pkg]) => pkg);

  return {packages, root, workspaces: Object.values(workspaceMap)};
}

function processDependencies(
  rootInfo: BunDependencyInfo,
  root: ParsedDependency,
  packageMap: Record<string, ParsedDependency>,
  prefix?: string
): void {
  for (const depType of dependencyTypes) {
    const collection = rootInfo[depType];
    if (!collection) {
      continue;
    }
    for (const name of Object.keys(collection)) {
      let pkg: ParsedDependency | undefined;
      if (prefix) {
        pkg = packageMap[`${prefix}/${name}`];
      }
      if (!pkg) {
        pkg = packageMap[name];
      }
      if (pkg) {
        root[depType].push(pkg);
      }
    }
  }
}
