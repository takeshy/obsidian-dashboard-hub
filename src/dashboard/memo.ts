import { normalizePath, TFile, type TAbstractFile, type App } from "obsidian";
import { EditConflict } from "./editConflict";
import { DASHBOARD_FOLDER } from "./types";

export const MEMO_FOLDER = "Dashboards/Memos";

export interface DocumentMemo {
  id: string;
  createdAt: string;
  text: string;
  quote?: string;
  quoteAnchor?: string;
  quotePrefix?: string;
  quoteSuffix?: string;
  pinned?: boolean;
}

export interface MemoFile {
  source: string;
  memos: DocumentMemo[];
}

interface MemoEntry {
  id: string;
  createdAt: string;
  pinned: boolean;
  anchor: string | null;
  quotePrefix: string;
  quoteSuffix: string;
  quote: string;
  body: string;
}

const ISO_DATE_LINE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const META_LINE_RE = /^([A-Za-z][A-Za-z0-9-]*):[ \t]*(.*)$/;
const ENTRY_SEPARATOR_RE = /\n[ \t]*\n---[ \t]*\n[ \t]*\n(?=\d{4}-\d{2}-\d{2}T[^\n]+Z\n)/;

const ILLEGAL_FILENAME_CHARS_RE = /[\\/:*?"<>|]/g;
const MAX_MEMO_BASENAME_LENGTH = 100;

function sanitizeMemoBaseName(sourcePath: string): string {
  const cleaned = sourcePath.replace(ILLEGAL_FILENAME_CHARS_RE, "_").replace(/\.+$/, "").trim() || "memo";
  return cleaned.length > MAX_MEMO_BASENAME_LENGTH ? cleaned.slice(0, MAX_MEMO_BASENAME_LENGTH).trim() : cleaned;
}

function memoFolder(baseDirectory = DASHBOARD_FOLDER): string {
  return `${baseDirectory}/Memos`;
}

export function memoPathFor(sourcePath: string, baseDirectory = DASHBOARD_FOLDER): string {
  return normalizePath(`${memoFolder(baseDirectory)}/${sanitizeMemoBaseName(sourcePath)}.md`);
}

async function resolveMemoFile(app: App, sourcePath: string, baseDirectory = DASHBOARD_FOLDER) {
  const folder = memoFolder(baseDirectory);
  const baseName = sanitizeMemoBaseName(sourcePath);
  for (let counter = 0; ; counter++) {
    const candidateName = counter === 0 ? baseName : `${baseName} (${counter})`;
    const candidatePath = normalizePath(`${folder}/${candidateName}.md`);
    const existing = app.vault.getAbstractFileByPath(candidatePath);
    if (!(existing instanceof TFile)) return { path: candidatePath, memos: [] };
    const parsed = parseMemoFile(await app.vault.cachedRead(existing));
    if (parsed.source === sourcePath) return { path: candidatePath, memos: parsed.memos };
  }
}

function normalizeNewlines(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

function splitFrontmatter(content: string) {
  const normalized = normalizeNewlines(content);
  if (!normalized.startsWith("---\n")) return { source: "", rest: normalized, header: "" };
  const end = normalized.indexOf("\n---", 3);
  if (end === -1) return { source: "", rest: normalized, header: "" };
  const closeLineEnd = normalized.indexOf("\n", end + 1);
  const frontmatter = normalized.slice(4, end);
  const rest = closeLineEnd === -1 ? "" : normalized.slice(closeLineEnd + 1);
  const sourceMatch = frontmatter.match(/^source:[ \t]*(.*)$/m);
  return { source: sourceMatch?.[1]?.trim().replace(/^["']|["']$/g, "") ?? "", rest, header: normalized.slice(0, end + 4) };
}

function splitQuoteAndBody(content: string, hasAnchor: boolean): { quote: string; body: string } {
  if (!hasAnchor) return { quote: "", body: content.trim() };
  const lines = content.split("\n");
  let start = 0;
  while (start < lines.length && !lines[start].trim()) start++;
  const quoteLines: string[] = [];
  let cursor = start;
  while (cursor < lines.length && /^>[ \t]?/.test(lines[cursor])) {
    quoteLines.push(lines[cursor].replace(/^>[ \t]?/, ""));
    cursor++;
  }
  if (!quoteLines.length) return { quote: "", body: content.trim() };
  return {
    quote: quoteLines.join("\n").trim(),
    body: lines.slice(cursor).join("\n").trim(),
  };
}

function parseEntryBlock(raw: string): MemoEntry | null {
  const trimmed = raw.trim();
  const lines = trimmed.split("\n");
  if (!ISO_DATE_LINE_RE.test(lines[0]?.trim() ?? "")) return null;

  const meta = new Map<string, string>();
  let cursor = 1;
  while (cursor < lines.length && lines[cursor].trim()) {
    const match = lines[cursor].match(META_LINE_RE);
    if (!match) break;
    meta.set(match[1].toLowerCase(), match[2].trim());
    cursor++;
  }
  const id = meta.get("id");
  if (!id) return null;

  const anchor = meta.get("anchor") ?? null;
  const { quote, body } = splitQuoteAndBody(lines.slice(cursor).join("\n"), anchor !== null);
  return {
    id,
    createdAt: lines[0].trim(),
    pinned: meta.get("pinned")?.toLowerCase() === "true",
    anchor,
    quotePrefix: meta.get("quote-prefix") ?? "",
    quoteSuffix: meta.get("quote-suffix") ?? "",
    quote,
    body,
  };
}

export function parseMemoFile(content: string, fallbackSource = ""): MemoFile {
  const { source, rest } = splitFrontmatter(content);
  const memos = rest
    .split(ENTRY_SEPARATOR_RE)
    .map((block) => block.trim())
    .filter(Boolean)
    .map(parseEntryBlock)
    .filter((entry): entry is MemoEntry => entry !== null)
    .map((entry) => ({
      id: entry.id,
      createdAt: entry.createdAt,
      text: entry.body,
      ...(entry.quote ? { quote: entry.quote } : {}),
      ...(entry.anchor ? { quoteAnchor: entry.anchor } : {}),
      ...(entry.quotePrefix ? { quotePrefix: entry.quotePrefix } : {}),
      ...(entry.quoteSuffix ? { quoteSuffix: entry.quoteSuffix } : {}),
      ...(entry.pinned ? { pinned: true } : {}),
    }));
  return { source: source || fallbackSource, memos };
}

function normalizeMetaValue(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function buildEntryBlock(memo: DocumentMemo): string {
  const lines = [memo.createdAt, `id: ${memo.id}`];
  if (memo.pinned) lines.push("pinned: true");
  if (memo.quoteAnchor) lines.push(`anchor: ${memo.quoteAnchor}`);
  if (memo.quotePrefix) lines.push(`quote-prefix: ${normalizeMetaValue(memo.quotePrefix)}`);
  if (memo.quoteSuffix) lines.push(`quote-suffix: ${normalizeMetaValue(memo.quoteSuffix)}`);

  const sections = [lines.join("\n")];
  if (memo.quote?.trim()) {
    sections.push(memo.quote.trim().split(/\r?\n/).map((line) => `> ${line}`).join("\n"));
  }
  if (memo.text.trim()) sections.push(memo.text.trim());
  return sections.join("\n\n");
}

export function serializeMemoFile(source: string, memos: DocumentMemo[]): string {
  const body = memos.map(buildEntryBlock).join("\n\n---\n\n");
  return `---\nsource: ${source}\n---\n\n${body}${body ? "\n" : ""}`;
}

async function ensureFolder(app: App, folder: string): Promise<void> {
  const parts = normalizePath(folder).split("/");
  let current = "";
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    if (!app.vault.getAbstractFileByPath(current)) {
      try { await app.vault.createFolder(current); }
      catch (error) { if (!app.vault.getAbstractFileByPath(current)) throw error; }
    }
  }
}

function selectedMemoFile(app: App, selected: TFile, baseDirectory: string) {
  const path = selected.path;
  if (!path.startsWith(memoFolder(baseDirectory) + "/") || !path.endsWith(".md")) return null;
  const file = app.vault.getAbstractFileByPath(path);
  return file instanceof TFile ? file : null;
}

export async function readMemos(app: App, sourcePath: string, baseDirectory = DASHBOARD_FOLDER, selected?: TFile): Promise<DocumentMemo[]> {
  // MemoList can contain renamed files or multiple notebooks for a single document.
  if (selected) {
    const file = selectedMemoFile(app, selected, baseDirectory);
    if (!file) return [];
    const parsed = parseMemoFile(await app.vault.cachedRead(file), file.basename);
    return parsed.source === sourcePath ? parsed.memos : [];
  }
  return (await resolveMemoFile(app, sourcePath, baseDirectory)).memos;
}

type MemoChange = { before: DocumentMemo; after?: DocumentMemo } | { before?: never; after: DocumentMemo };

function applyMemoChange(content: string, source: string, change: MemoChange): string {
  const { before, after } = change;
  const { source: currentSource, rest, header } = splitFrontmatter(content);
  if (currentSource !== source) throw new EditConflict();
  const id = before ? before.id : after.id;
  const blocks = rest.trim() ? rest.trim().split(ENTRY_SEPARATOR_RE) : [];
  const matches = blocks.flatMap((block, index) => {
    const entry = parseEntryBlock(block);
    return entry?.id === id ? [index] : [];
  });
  if (!before) {
    if (matches.length) throw new EditConflict();
    blocks.push(buildEntryBlock(after));
  } else {
    const index = matches[0];
    if (matches.length !== 1 || (after && after.id !== before.id)) throw new EditConflict();
    const current = parseMemoFile(blocks[index]).memos[0];
    if (!current || buildEntryBlock(current) !== buildEntryBlock(before)) throw new EditConflict();
    if (after) blocks[index] = buildEntryBlock(after);
    else blocks.splice(index, 1);
  }
  return header + "\n\n" + (blocks.length ? blocks.join("\n\n---\n\n") + "\n" : "");
}

/** Apply one operation to the latest contents, without replacing other windows' memos. */
export async function changeMemo(app: App, source: string, change: MemoChange, baseDirectory = DASHBOARD_FOLDER, selected?: TFile) {
  const { vault } = app;
  if (selected) {
    const file = selectedMemoFile(app, selected, baseDirectory);
    if (!file) throw new EditConflict();
    await vault.process(file, current => applyMemoChange(current, source, change));
    return;
  }
  if (!change.before) await ensureFolder(app, memoFolder(baseDirectory));
  const { path } = await resolveMemoFile(app, source, baseDirectory);
  let file = vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) {
    if (change.before) throw new EditConflict();
    try {
      await vault.create(path, serializeMemoFile(source, [change.after]));
      return;
    } catch (error) {
      // Two composers can create the first memo at the same time.
      file = vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) throw error;
    }
  }
  await vault.process(file, current => applyMemoChange(current, source, change));
}

export function watchMemoFiles(
  app: App, baseDirectory: string | undefined, source: string | undefined,
  refresh: (file: TAbstractFile) => void, selected?: TFile,
) {
  const folder = memoFolder(baseDirectory);
  const base = source ? memoPathFor(source, baseDirectory).slice(0, -3) : "";
  const relevant = (path: string) => {
    if (selected) return path === selected.path || selected.path.startsWith(path + "/");
    if (path === folder || folder.startsWith(path + "/")) return true;
    if (!path.startsWith(folder + "/") || !path.endsWith(".md")) return false;
    return !base || path === base + ".md" || (path.startsWith(base) && /^ \(\d+\)\.md$/.test(path.slice(base.length)));
  };
  const changed = (file: TAbstractFile, oldPath?: string) => {
    if (relevant(file.path) || (oldPath && relevant(oldPath))) refresh(file);
  };
  const { vault } = app;
  const refs = [
    vault.on("modify", changed), vault.on("create", changed),
    vault.on("delete", changed), vault.on("rename", changed),
  ];
  return () => refs.forEach(ref => vault.offref(ref));
}

export type MemoCache = WeakMap<TAbstractFile, Promise<MemoFile>>;

export async function listMemoFiles(app: App, baseDirectory = DASHBOARD_FOLDER, cache: MemoCache = new WeakMap()): Promise<Array<{ file: TFile; source: string; memos: DocumentMemo[] }>> {
  const prefix = `${memoFolder(baseDirectory)}/`;
  const files = app.vault
    .getMarkdownFiles()
    .filter((file) => file.path.startsWith(prefix))
    .sort((a, b) => b.stat.mtime - a.stat.mtime);

  const rows = [];
  for (const file of files) {
    let pending = cache.get(file);
    if (!pending) {
      pending = app.vault.cachedRead(file).then(content => parseMemoFile(content, file.basename));
      cache.set(file, pending);
    }
    const parsed = await pending.catch(error => {
      if (cache.get(file) === pending) cache.delete(file);
      throw error;
    });
    if (parsed.memos.length) rows.push({ file, source: parsed.source, memos: parsed.memos });
  }
  return rows;
}

type MemoRow = Awaited<ReturnType<typeof listMemoFiles>>[number];

export function searchMemoFiles(rows: MemoRow[], query: string) {
  const needle = query.trim().toLowerCase();
  const results: { row: MemoRow; memoId?: string; preview?: string }[] = [];
  for (const row of rows) {
    if (!needle) {
      results.push({ row });
      continue;
    }
    const before = results.length;
    for (const memo of row.memos) {
      for (const field of [memo.text, memo.quote]) {
        if (!field) continue;
        const index = field.toLowerCase().indexOf(needle);
        if (index < 0) continue;
        const start = Math.max(0, index - 12);
        const preview = (start ? "…" : "") + field.slice(start, index + needle.length + 80);
        results.push({ row, memoId: memo.id, preview });
        break;
      }
    }
    if (results.length === before && row.source.toLowerCase().includes(needle)) {
      results.push({ row });
    }
  }
  return results;
}
