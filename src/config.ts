import fs from "node:fs";
import path from "node:path";
import { HdlinterConfig, RuntimeConfig } from "./types";

export const CONFIG_FILE_NAMES = ["hdlinter.config.json", ".hdlinterrc.json", ".hdlinter/config.json"];

export const DEFAULT_CONFIG: HdlinterConfig = {
  ignore: [],
  allowMissingHeaders: false
};

export function loadRuntimeConfig(workspaceRoot: string): RuntimeConfig {
  for (const fileName of CONFIG_FILE_NAMES) {
    const absolutePath = path.resolve(workspaceRoot, fileName);
    if (!fs.existsSync(absolutePath)) {
      continue;
    }

    const parsed = JSON.parse(fs.readFileSync(absolutePath, "utf8")) as Partial<HdlinterConfig>;
    return {
      ignore: Array.isArray(parsed.ignore) ? parsed.ignore.filter((item): item is string => typeof item === "string") : [],
      allowMissingHeaders: parsed.allowMissingHeaders === true,
      configPath: absolutePath
    };
  }

  return { ...DEFAULT_CONFIG };
}

export function writeRuntimeConfig(workspaceRoot: string, config: HdlinterConfig, configPath?: string): string {
  const absolutePath = configPath ?? path.resolve(workspaceRoot, CONFIG_FILE_NAMES[0]);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  return absolutePath;
}

export function addIgnorePattern(workspaceRoot: string, pattern: string): RuntimeConfig {
  const current = loadRuntimeConfig(workspaceRoot);
  const ignore = Array.from(new Set([...current.ignore, normalizeConfigPath(pattern)])).sort();
  const next: HdlinterConfig = {
    ignore,
    allowMissingHeaders: current.allowMissingHeaders
  };

  const configPath = writeRuntimeConfig(workspaceRoot, next, current.configPath);
  return { ...next, configPath };
}

export function shouldIgnorePath(workspacePath: string, ignorePatterns: string[]): boolean {
  const normalizedPath = normalizeConfigPath(workspacePath);
  return ignorePatterns.some((pattern) => globToRegExp(normalizeConfigPath(pattern)).test(normalizedPath));
}

export function normalizeConfigPath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "");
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
