export interface ColorEnv {
  stdoutIsTTY?: boolean;
  stderrIsTTY?: boolean;
  env?: Record<string, string | undefined>;
}

export interface Colorizer {
  red(value: string): string;
  yellow(value: string): string;
  green(value: string): string;
  cyan(value: string): string;
  dim(value: string): string;
  bold(value: string): string;
}

const ANSI = {
  red: ["\x1b[31m", "\x1b[39m"],
  yellow: ["\x1b[33m", "\x1b[39m"],
  green: ["\x1b[32m", "\x1b[39m"],
  cyan: ["\x1b[36m", "\x1b[39m"],
  dim: ["\x1b[2m", "\x1b[22m"],
  bold: ["\x1b[1m", "\x1b[22m"]
} as const;

export function shouldUseColor(target: "stdout" | "stderr", options: ColorEnv = {}): boolean {
  const env = options.env ?? process.env;
  if (env.NO_COLOR !== undefined) {
    return false;
  }
  if (env.FORCE_COLOR !== undefined) {
    return env.FORCE_COLOR !== "0";
  }

  const isTTY =
    target === "stdout"
      ? options.stdoutIsTTY ?? process.stdout.isTTY
      : options.stderrIsTTY ?? process.stderr.isTTY;

  return Boolean(isTTY);
}

export function createColorizer(enabled: boolean): Colorizer {
  return {
    red: (value) => color(value, ANSI.red, enabled),
    yellow: (value) => color(value, ANSI.yellow, enabled),
    green: (value) => color(value, ANSI.green, enabled),
    cyan: (value) => color(value, ANSI.cyan, enabled),
    dim: (value) => color(value, ANSI.dim, enabled),
    bold: (value) => color(value, ANSI.bold, enabled)
  };
}

function color(value: string, codes: readonly [string, string], enabled: boolean): string {
  return enabled ? `${codes[0]}${value}${codes[1]}` : value;
}
