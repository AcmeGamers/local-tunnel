import type { LogLevel } from "./config.js";

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

export function createLogger(level: LogLevel) {
  const shouldLog = (l: LogLevel) => LEVEL_ORDER[l] >= LEVEL_ORDER[level];
  return {
    debug: (message: string) => shouldLog("debug") && console.log(`[debug] ${message}`),
    info: (message: string) => shouldLog("info") && console.log(message),
    warn: (message: string) => shouldLog("warn") && console.warn(`[warn] ${message}`),
    error: (message: string) => shouldLog("error") && console.error(`[error] ${message}`),
  };
}

export type Logger = ReturnType<typeof createLogger>;
