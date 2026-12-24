import fs from 'fs';
import path from 'path';
import { LOGS_DIR } from './paths';
import type { RequestTiming } from './http/requestTiming';

export type LogLevel = 'INFO' | 'WARN' | 'ERROR' | 'HTTP' | 'DEBUG';

interface LogEntry {
  timestamp: string;
  level: LogLevel;
  tag: string;
  message: string;
  meta?: any;
}


const APP_LOG_FILE = path.join(LOGS_DIR, 'foms.log');
const ERROR_LOG_FILE = path.join(LOGS_DIR, 'error.log');
const MAX_LOG_SIZE_BYTES = 10 * 1024 * 1024; // 10MB per log file

// Ensure logs directory exists
if (!fs.existsSync(LOGS_DIR)) {
  try {
    fs.mkdirSync(LOGS_DIR, { recursive: true });
  } catch (err) {
    console.error('[Logger Init Error] Could not create logs directory:', err);
  }
}

// In-memory circular buffer for fast real-time UI viewing in Admin Portal
const IN_MEMORY_LOG_LIMIT = 200;
const inMemoryLogs: LogEntry[] = [];

function rotateIfNeeded(filePath: string) {
  try {
    if (fs.existsSync(filePath)) {
      const stats = fs.statSync(filePath);
      if (stats.size > MAX_LOG_SIZE_BYTES) {
        const backupPath = `${filePath}.${Date.now()}.bak`;
        fs.renameSync(filePath, backupPath);
      }
    }
  } catch {}
}

// Lines are batched and appended every FLUSH_INTERVAL_MS (one write per file per batch)
// instead of opening the file for every request. Order is kept, and anything still
// buffered is written synchronously when the process exits.
const FLUSH_INTERVAL_MS = 200;
const pendingLines = new Map<string, string[]>();
let flushTimer: NodeJS.Timeout | null = null;

function flushLogs() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  for (const [filePath, lines] of pendingLines) {
    if (lines.length === 0) continue;
    pendingLines.set(filePath, []);
    try {
      rotateIfNeeded(filePath);
      fs.appendFileSync(filePath, lines.join('\n') + '\n', 'utf-8');
    } catch (err) {
      // If disk write fails, at least fail quietly to console
      console.error('[Logger Write Error]', err);
    }
  }
}

process.on('exit', flushLogs);

function writeToFile(filePath: string, line: string) {
  const lines = pendingLines.get(filePath);
  if (lines) lines.push(line);
  else pendingLines.set(filePath, [line]);
  if (!flushTimer) {
    flushTimer = setTimeout(flushLogs, FLUSH_INTERVAL_MS);
    if (flushTimer.unref) flushTimer.unref();
  }
}

const KL_LOG_TIME = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kuala_Lumpur',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  hourCycle: 'h23',
});

/** 'YYYY-MM-DD HH:mm:ss.mmm' in Malaysia time (UTC+8), whatever the server's own time zone is */
function formatTimestamp(): string {
  const now = new Date();
  const p: Record<string, string> = {};
  for (const x of KL_LOG_TIME.formatToParts(now)) p[x.type] = x.value;
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}.${String(now.getMilliseconds()).padStart(3, '0')}`;
}

function safeConsole(type: 'log' | 'warn' | 'error', message: string) {
  try {
    console[type](message);
  } catch {}
}

class Logger {
  private formatLog(level: LogLevel, tag: string, message: string, meta?: any): { formatted: string; entry: LogEntry } {
    const ts = formatTimestamp();
    const metaStr = meta ? ` | Meta: ${typeof meta === 'object' ? JSON.stringify(meta) : meta}` : '';
    const formatted = `[${ts}] [${level.padEnd(5)}] [${tag}] ${message}${metaStr}`;
    const entry: LogEntry = {
      timestamp: ts,
      level,
      tag,
      message,
      meta,
    };
    return { formatted, entry };
  }

  private pushInMemory(entry: LogEntry) {
    inMemoryLogs.unshift(entry);
    if (inMemoryLogs.length > IN_MEMORY_LOG_LIMIT) {
      inMemoryLogs.pop();
    }
  }

  info(tag: string, message: string, meta?: any) {
    const { formatted, entry } = this.formatLog('INFO', tag, message, meta);
    safeConsole('log', formatted);
    writeToFile(APP_LOG_FILE, formatted);
    this.pushInMemory(entry);
  }

  warn(tag: string, message: string, meta?: any) {
    const { formatted, entry } = this.formatLog('WARN', tag, message, meta);
    safeConsole('warn', formatted);
    writeToFile(APP_LOG_FILE, formatted);
    this.pushInMemory(entry);
  }

  error(tag: string, message: string, error?: any, meta?: any) {
    let errDetail = '';
    if (error instanceof Error) {
      errDetail = `\nStack: ${error.stack}`;
    } else if (error) {
      errDetail = ` | Error: ${typeof error === 'object' ? JSON.stringify(error) : error}`;
    }

    const { formatted, entry } = this.formatLog('ERROR', tag, message + errDetail, meta);
    safeConsole('error', formatted);
    writeToFile(APP_LOG_FILE, formatted);
    writeToFile(ERROR_LOG_FILE, formatted);
    this.pushInMemory(entry);
  }

  /** One line per request. A slow one says whether the server or the phone's connection took the time. */
  http(method: string, url: string, status: number, time: RequestTiming, ip: string, extra?: string) {
    const level: LogLevel = status >= 500 ? 'ERROR' : status >= 400 ? 'WARN' : 'HTTP';
    const durationMs = time.total;
    const slowTag = durationMs <= 1000 ? ''
      : ` [${time.working > 1000 ? 'SLOW REQUEST' : 'SLOW NETWORK'}: receiving ${time.receiving}ms, server ${time.working}ms, sending ${time.sending}ms]`;
    const message = `${method} ${url} ${status} - ${durationMs}ms [IP: ${ip}]${slowTag}${extra ? ` (${extra})` : ''}`;
    const { formatted, entry } = this.formatLog(level, 'HTTP', message);

    if (level === 'ERROR') {
      safeConsole('error', formatted);
      writeToFile(ERROR_LOG_FILE, formatted);
    } else if (level === 'WARN') {
      safeConsole('warn', formatted);
    } else if (durationMs > 1000 || process.env.VERBOSE_CONSOLE === 'true') {
      // Print slow requests or when explicitly enabled to console to prevent Windows CMD stdout blocking
      safeConsole('log', formatted);
    }
    writeToFile(APP_LOG_FILE, formatted);
    this.pushInMemory(entry);
  }

  debug(tag: string, message: string, meta?: any) {
    if (process.env.DEBUG === 'true') {
      const { formatted, entry } = this.formatLog('DEBUG', tag, message, meta);
      console.log(formatted);
      writeToFile(APP_LOG_FILE, formatted);
      this.pushInMemory(entry);
    }
  }

  getRecentLogs(limit = 100, level?: LogLevel): LogEntry[] {
    if (!level) {
      return inMemoryLogs.slice(0, limit);
    }
    return inMemoryLogs.filter((l) => l.level === level).slice(0, limit);
  }

  getLogFilePath(type: 'app' | 'error' = 'app'): string {
    flushLogs(); // callers read the file right away (log download)
    return type === 'error' ? ERROR_LOG_FILE : APP_LOG_FILE;
  }
}

export const logger = new Logger();
