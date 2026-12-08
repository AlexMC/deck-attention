// deck-attention: what needs your attention, shared between Stream Deck plugins and anything else on this computer.
// See SPEC.md. The bus is a folder of JSON files, one per source; there's no server.
import { execFile } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";

export const VERSION = 1;

/** Most urgent first. */
export const LEVELS = ["needs-you", "failed", "done", "info"] as const;
export type Level = (typeof LEVELS)[number];

export type AttentionItem = {
  /** Unique within its source. */
  id: string;
  level: Level;
  /** What it is, short: "dev · omp", "P2 X1C". */
  title: string;
  /** What happened, short: "Approve rm -rf build?", "Print finished". */
  detail?: string;
  /** When it started needing attention, ISO 8601. */
  since?: string;
  /** #rrggbb, for consumers that colour items by source. */
  color?: string;
  /** What a handler needs to open it, such as a pane or printer ID. Filled into handler URLs as {ref}. */
  ref?: string;
  /** A URL that opens it, used when no source handles this source's items. */
  open?: string;
};

export type Source = {
  version: number;
  /** Reverse-domain ID: a plugin UUID or an app's bundle ID, such as com.superlogical.rex. */
  source: string;
  /** Short name for people: "Rex", "Print Deck". */
  name: string;
  /** When the file was written, ISO 8601. */
  updated: string;
  /** After this the file is stale and ignored; a running source rewrites it before then. */
  expires?: string;
  items: AttentionItem[];
  /** URL templates this source offers for opening items, by the source whose items they open. */
  handles?: Record<string, string>;
};

/** An item as a consumer sees it: which source it came from and how to open it, if it can be opened. */
export type BoardItem = AttentionItem & { source: string; sourceName: string; openUrl?: string };

/** Where sources write: DECK_ATTENTION_DIR, else the platform's per-user application data folder. */
export function attentionDir(): string {
  if (process.env.DECK_ATTENTION_DIR) return process.env.DECK_ATTENTION_DIR;
  if (platform() === "darwin") return join(homedir(), "Library", "Application Support", "deck-attention", "sources");
  if (platform() === "win32") return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "deck-attention", "sources");
  return join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "deck-attention", "sources");
}

/** A source file's contents, checked; null when it isn't a version 1 source or has expired. */
export function parseSource(value: unknown, now = Date.now()): Source | null {
  if (!isObject(value) || value.version !== VERSION) return null;
  const { source, name, updated, expires, handles } = value;
  if (typeof source !== "string" || !source || typeof updated !== "string") return null;
  if (typeof expires === "string" && Date.parse(expires) < now) return null;
  // Lua and some other encoders write an empty list as {}.
  const rawItems = Array.isArray(value.items) ? value.items : [];
  const items = rawItems.flatMap((item): AttentionItem[] => {
    if (!isObject(item) || typeof item.id !== "string" || typeof item.title !== "string") return [];
    const level = item.level;
    if (!isLevel(level)) return [];
    return [{
      id: item.id,
      level,
      title: item.title,
      ...optionalString(item, "detail"),
      ...optionalString(item, "since"),
      ...optionalString(item, "color"),
      ...optionalString(item, "ref"),
      ...optionalString(item, "open")
    }];
  });
  const handled = isObject(handles)
    ? Object.fromEntries(Object.entries(handles).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
    : undefined;
  return {
    version: VERSION,
    source,
    name: typeof name === "string" && name ? name : source,
    updated,
    ...(typeof expires === "string" ? { expires } : {}),
    items,
    ...(handled && Object.keys(handled).length ? { handles: handled } : {})
  };
}

/**
 * Every live item except those from `exclude`d sources, most urgent first, then longest waiting.
 * Each gets the URL that opens it: a handler some source offers for its source, else its own `open`.
 */
export function boardItems(sources: Source[], exclude: readonly string[] = []): BoardItem[] {
  const handlers = new Map<string, string>();
  for (const source of sources) {
    for (const [handled, template] of Object.entries(source.handles ?? {})) if (!handlers.has(handled)) handlers.set(handled, template);
  }
  const rank = (level: Level) => LEVELS.indexOf(level);
  return sources
    .filter((source) => !exclude.includes(source.source))
    .flatMap((source) => source.items.map((item): BoardItem => {
      const template = handlers.get(source.source);
      const openUrl = template ? fillTemplate(template, item, source.source) : item.open;
      return { ...item, source: source.source, sourceName: source.name, ...(openUrl ? { openUrl } : {}) };
    }))
    .sort((left, right) => rank(left.level) - rank(right.level) || (left.since ?? "").localeCompare(right.since ?? ""));
}

/** Fills {ref}, {id} and {source} into a handler URL, each URL-encoded. */
export function fillTemplate(template: string, item: AttentionItem, source: string): string {
  return template
    .replaceAll("{ref}", encodeURIComponent(item.ref ?? item.id))
    .replaceAll("{id}", encodeURIComponent(item.id))
    .replaceAll("{source}", encodeURIComponent(source));
}

/** Opens an item with the system's URL handler. Stream Deck deep links should carry streamdeck=hidden. */
export function openItem(item: BoardItem): Promise<void> {
  const url = item.openUrl;
  if (!url) return Promise.reject(new Error(`${item.sourceName} items can't be opened`));
  const [command, args] = platform() === "darwin" ? ["open", [url]] : platform() === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  return new Promise((resolve, reject) => execFile(command, args, (error) => error ? reject(error) : resolve()));
}

type PublisherOptions = {
  handles?: Record<string, string>;
  /** How often to rewrite the file while nothing changes; it expires after twice this. Default one minute. */
  heartbeatMs?: number;
  dir?: string;
};

/** Publishes one source's items. Rewrites its file on every change and once a heartbeat; removes it on close. */
export class AttentionPublisher {
  private items: AttentionItem[] = [];
  private readonly timer: NodeJS.Timeout;
  private readonly path: string;
  private readonly heartbeatMs: number;

  constructor(readonly source: string, readonly name: string, private readonly options: PublisherOptions = {}) {
    const dir = options.dir ?? attentionDir();
    mkdirSync(dir, { recursive: true });
    this.path = join(dir, `${source}.json`);
    this.heartbeatMs = options.heartbeatMs ?? 60_000;
    this.write();
    this.timer = setInterval(() => this.write(), this.heartbeatMs);
    this.timer.unref();
  }

  publish(items: AttentionItem[]): void {
    if (JSON.stringify(items) === JSON.stringify(this.items)) return;
    this.items = items;
    this.write();
  }

  close(): void {
    clearInterval(this.timer);
    try {
      unlinkSync(this.path);
    } catch {
      // Already gone.
    }
  }

  private write(): void {
    const now = Date.now();
    const file: Source = {
      version: VERSION,
      source: this.source,
      name: this.name,
      updated: new Date(now).toISOString(),
      expires: new Date(now + this.heartbeatMs * 2).toISOString(),
      items: this.items,
      ...(this.options.handles ? { handles: this.options.handles } : {})
    };
    const temporary = `${this.path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(file)}\n`);
    renameSync(temporary, this.path);
  }
}

type BoardOptions = {
  /** Sources this consumer shows in its own way, usually itself. */
  exclude?: readonly string[];
  dir?: string;
};

/** Reads every source and keeps the combined list current: on any change in the folder, and as files expire. */
export class AttentionBoard {
  items: BoardItem[] = [];
  private readonly listeners = new Set<() => void>();
  private watcher: FSWatcher | undefined;
  private timer: NodeJS.Timeout | undefined;
  private signature = "";
  private readonly dir: string;

  constructor(private readonly options: BoardOptions = {}) {
    this.dir = options.dir ?? attentionDir();
  }

  start(): void {
    mkdirSync(this.dir, { recursive: true });
    this.read();
    this.watcher = watch(this.dir, () => this.read());
    // Expiry isn't a file event, so look again every so often.
    this.timer = setInterval(() => this.read(), 15_000);
    this.timer.unref();
  }

  close(): void {
    this.watcher?.close();
    clearInterval(this.timer);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Reads the folder now; called by the watcher, and by tests. */
  read(): void {
    const sources = readSources(this.dir);
    const items = boardItems(sources, this.options.exclude);
    const signature = JSON.stringify(items);
    if (signature === this.signature) return;
    this.signature = signature;
    this.items = items;
    for (const listener of this.listeners) listener();
  }
}

export function readSources(dir = attentionDir(), now = Date.now()): Source[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    try {
      const source = parseSource(JSON.parse(readFileSync(join(dir, name), "utf8")), now);
      return source ? [source] : [];
    } catch {
      // Half-written by a writer that doesn't rename, or not JSON: skip until it's rewritten.
      return [];
    }
  });
}

function isLevel(value: unknown): value is Level {
  return LEVELS.some((level) => level === value);
}

function optionalString(value: Record<string, unknown>, key: string): Record<string, string> {
  const field = value[key];
  return typeof field === "string" && field ? { [key]: field } : {};
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
