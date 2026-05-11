import fs from "node:fs";
import path from "node:path";
import { defaultResolvedSchema, resolveHeaderSchema } from "./schema";
import { HdlinterConfig, LoadedWorkspaceConfig, RuntimeConfig } from "./types";

export const CONFIG_FILE_NAME = "hdlinter.conf.json";
export const CONFIG_FILE_NAMES = [CONFIG_FILE_NAME];

export interface ConfigLoadOptions {
  searchUp?: boolean;
  createIfMissing?: boolean;
}

interface RawConfigReadResult {
  raw: Record<string, unknown>;
  configPath?: string;
  parseError?: string;
  workspaceRoot: string;
  configFound: boolean;
  createdConfig: boolean;
}

export const DEFAULT_CONFIG: HdlinterConfig = {
  ignore: [],
  allowMissingHeaders: false
};

export function readRawConfigObject(workspaceRoot: string, options: ConfigLoadOptions = {}): RawConfigReadResult {
  const configResolution = resolveConfigPath(workspaceRoot, options);
  if (!configResolution.configPath) {
    return {
      raw: {},
      workspaceRoot: configResolution.workspaceRoot,
      configFound: false,
      createdConfig: false
    };
  }

  const absolutePath = configResolution.configPath;
  let fileText: string;
  try {
    fileText = fs.readFileSync(absolutePath, "utf8");
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return {
      raw: {},
      configPath: absolutePath,
      workspaceRoot: configResolution.workspaceRoot,
      configFound: true,
      createdConfig: configResolution.createdConfig,
      parseError: `Could not read ${path.basename(absolutePath)}: ${msg}`
    };
  }

  if (fileText.trim() === "") {
    return {
      raw: {},
      configPath: absolutePath,
      workspaceRoot: configResolution.workspaceRoot,
      configFound: true,
      createdConfig: configResolution.createdConfig
    };
  }

  try {
    const parsed: unknown = JSON.parse(fileText);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        raw: {},
        configPath: absolutePath,
        workspaceRoot: configResolution.workspaceRoot,
        configFound: true,
        createdConfig: configResolution.createdConfig,
        parseError: `Config root must be a JSON object in ${path.basename(absolutePath)}.`
      };
    }
    return {
      raw: parsed as Record<string, unknown>,
      configPath: absolutePath,
      workspaceRoot: configResolution.workspaceRoot,
      configFound: true,
      createdConfig: configResolution.createdConfig
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return {
      raw: {},
      configPath: absolutePath,
      workspaceRoot: configResolution.workspaceRoot,
      configFound: true,
      createdConfig: configResolution.createdConfig,
      parseError: `Invalid JSON in ${path.basename(absolutePath)}: ${msg}`
    };
  }
}

export function normalizeRuntimeFromRaw(raw: Record<string, unknown>, configPath?: string): RuntimeConfig {
  const aliasesRaw =
    raw.fieldAliases && typeof raw.fieldAliases === "object" && raw.fieldAliases !== null && !Array.isArray(raw.fieldAliases)
      ? (raw.fieldAliases as Record<string, unknown>)
      : undefined;

  const fieldAliases =
    aliasesRaw !== undefined
      ? Object.fromEntries(
          Object.entries(aliasesRaw).filter((entry): entry is [string, string] => typeof entry[1] === "string")
        )
      : undefined;

  return {
    ignore: Array.isArray(raw.ignore) ? raw.ignore.filter((item): item is string => typeof item === "string") : [],
    allowMissingHeaders: raw.allowMissingHeaders === true,
    schemaVersion: typeof raw.schemaVersion === "number" ? raw.schemaVersion : undefined,
    statuses: Array.isArray(raw.statuses)
      ? raw.statuses.filter((item): item is string => typeof item === "string")
      : undefined,
    fieldAliases,
    stripUnknownHeaderFields: raw.stripUnknownHeaderFields === true,
    header: raw.header as RuntimeConfig["header"],
    configPath
  };
}

export function loadWorkspaceConfig(workspaceRoot: string, options: ConfigLoadOptions = {}): LoadedWorkspaceConfig {
  const { raw, configPath, parseError, configFound, createdConfig, workspaceRoot: resolvedWorkspaceRoot } = readRawConfigObject(
    workspaceRoot,
    options
  );
  if (parseError) {
    return {
      runtime: normalizeRuntimeFromRaw({}, configPath),
      schema: defaultResolvedSchema(),
      schemaErrors: [parseError],
      workspaceRoot: resolvedWorkspaceRoot,
      configFound,
      createdConfig
    };
  }

  const runtime = normalizeRuntimeFromRaw(raw, configPath);
  const { schema, errors } = resolveHeaderSchema(raw);
  return {
    runtime,
    schema,
    schemaErrors: errors,
    workspaceRoot: resolvedWorkspaceRoot,
    configFound,
    createdConfig
  };
}

export function loadRuntimeConfig(workspaceRoot: string, options: ConfigLoadOptions = {}): RuntimeConfig {
  const { raw, configPath, parseError } = readRawConfigObject(workspaceRoot, options);
  if (parseError) {
    return { ignore: [], allowMissingHeaders: false, configPath };
  }

  return normalizeRuntimeFromRaw(raw, configPath);
}

export function writeRuntimeConfig(workspaceRoot: string, config: HdlinterConfig, configPath?: string): string {
  const absolutePath = configPath ?? path.resolve(workspaceRoot, CONFIG_FILE_NAME);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  return absolutePath;
}

export function addIgnorePattern(
  workspaceRoot: string,
  pattern: string,
  options: ConfigLoadOptions = { searchUp: true, createIfMissing: true }
): RuntimeConfig {
  const result = readRawConfigObject(workspaceRoot, options);
  if (result.parseError) {
    throw new Error(result.parseError);
  }

  const normalizedPattern = normalizeConfigPath(pattern);

  if (!result.configPath) {
    if (options.createIfMissing !== true) {
      throw new Error(`${CONFIG_FILE_NAME} was not found.`);
    }
    const absolutePath = path.resolve(result.workspaceRoot, CONFIG_FILE_NAME);
    const initialRaw: Record<string, unknown> = {
      ignore: [normalizedPattern],
      allowMissingHeaders: false
    };
    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(absolutePath, `${JSON.stringify(initialRaw, null, 2)}\n`, "utf8");
    return normalizeRuntimeFromRaw(initialRaw, absolutePath);
  }

  const nextRaw = { ...result.raw };
  const existing = Array.isArray(nextRaw.ignore)
    ? nextRaw.ignore.filter((item): item is string => typeof item === "string")
    : [];
  nextRaw.ignore = Array.from(new Set([...existing, normalizedPattern])).sort();
  fs.writeFileSync(result.configPath, `${JSON.stringify(nextRaw, null, 2)}\n`, "utf8");
  return normalizeRuntimeFromRaw(nextRaw, result.configPath);
}

export function shouldIgnorePath(workspacePath: string, ignorePatterns: string[]): boolean {
  const normalizedPath = normalizeConfigPath(workspacePath);
  return ignorePatterns.some((pattern) => globToRegExp(normalizeConfigPath(pattern)).test(normalizedPath));
}

export function normalizeConfigPath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "");
}

export function findConfigPath(startPath: string): string | undefined {
  let current = directoryForSearch(startPath);

  while (true) {
    const candidate = path.join(current, CONFIG_FILE_NAME);
    if (fs.existsSync(candidate)) {
      return candidate;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

export function findProjectRoot(startPath: string): string {
  let current = directoryForSearch(startPath);

  while (true) {
    if (fs.existsSync(path.join(current, "package.json")) || fs.existsSync(path.join(current, ".git"))) {
      return current;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      return directoryForSearch(startPath);
    }
    current = parent;
  }
}

function resolveConfigPath(
  workspaceRoot: string,
  options: ConfigLoadOptions
): { configPath?: string; workspaceRoot: string; createdConfig: boolean } {
  const searchRoot = directoryForSearch(workspaceRoot);
  const directPath = path.join(searchRoot, CONFIG_FILE_NAME);
  const existingPath = options.searchUp === true ? findConfigPath(searchRoot) : fs.existsSync(directPath) ? directPath : undefined;

  if (existingPath) {
    return {
      configPath: existingPath,
      workspaceRoot: path.dirname(existingPath),
      createdConfig: false
    };
  }

  if (options.createIfMissing === true) {
    const projectRoot = findProjectRoot(searchRoot);
    const configPath = path.join(projectRoot, CONFIG_FILE_NAME);
    if (!fs.existsSync(configPath)) {
      fs.writeFileSync(configPath, "", "utf8");
    }
    return {
      configPath,
      workspaceRoot: projectRoot,
      createdConfig: true
    };
  }

  return {
    workspaceRoot: searchRoot,
    createdConfig: false
  };
}

function directoryForSearch(startPath: string): string {
  const resolved = path.resolve(startPath);
  try {
    const stat = fs.statSync(resolved);
    if (stat.isFile()) {
      return path.dirname(resolved);
    }
  } catch {
    // Treat missing paths as directories so callers can decide whether to create config there.
  }

  return resolved;
}

function globToRegExp(pattern: string): RegExp {
  let source = "^";

  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    const next = pattern[index + 1];

    if (char === "*" && next === "*") {
      const after = pattern[index + 2];
      if (after === "/") {
        source += "(?:.*\\/)?";
        index += 2;
      } else {
        source += ".*";
        index += 1;
      }
      continue;
    }

    if (char === "*") {
      source += "[^/]*";
      continue;
    }

    if (char === "?") {
      source += "[^/]";
      continue;
    }

    source += escapeRegExp(char);
  }

  source += "$";
  return new RegExp(source);
}

function escapeRegExp(value: string): string {
  return value.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
}
