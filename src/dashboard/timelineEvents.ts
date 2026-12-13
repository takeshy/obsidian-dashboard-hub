import { TFile, type Vault } from "obsidian";
import { ensureVaultFolder } from "./dashboardFile";
import { DASHBOARD_FOLDER } from "./types";

import { appendPost, FRONTMATTER_RE, POST_SEPARATOR_RE } from "./timelineThreads";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function sanitizeTimelineName(value: string): string {
  return value.trim().replace(/\.md$/i, "").replace(/[\\/:*?"<>|#[\]\n\r\t]+/g, "-")
    .replace(/\s+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "Timeline";
}

function dayKey(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function timelineDir(name: string, baseDirectory = DASHBOARD_FOLDER): string {
  return `${baseDirectory}/Timeline/${sanitizeTimelineName(name)}`;
}

function blocks(content: string): string[] {
  return content.replace(FRONTMATTER_RE, "").split(POST_SEPARATOR_RE).map((block) => block.trim()).filter(Boolean);
}

function entryCreatedAt(block: string): Date | null {
  const marker = block.match(/<!--\s*timeline-post:\s*([^>]+?)\s*-->/)?.[1]?.trim();
  const firstLine = block.split(/\r?\n/, 1)[0]?.trim();
  const value = marker || firstLine;
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Read the entries stored for one Timeline day. Calendar events remain on
 * their scheduled day; their embedded timestamp records when they were added.
 * This is the canonical AI-facing Timeline query. */
export async function readTimelineEntriesForDay(vault: Vault, timelineName: string, day: string, baseDirectory = DASHBOARD_FOLDER): Promise<string[]> {
  if (!DAY_RE.test(day)) return [];
  const dir = timelineDir(timelineName, baseDirectory);
  const file = vault.getAbstractFileByPath(`${dir}/${day}.md`);
  if (!(file instanceof TFile)) return [];
  return blocks(await vault.read(file)).sort((a, b) =>
    (entryCreatedAt(a)?.getTime() ?? 0) - (entryCreatedAt(b)?.getTime() ?? 0),
  );
}

async function getDayFile(vault: Vault, path: string): Promise<TFile> {
  const existing = vault.getAbstractFileByPath(path);
  if (existing instanceof TFile) return existing;
  try { return await vault.create(path, ""); }
  catch (error) {
    const created = vault.getAbstractFileByPath(path);
    if (created instanceof TFile) return created;
    throw error;
  }
}

function writeBlocks(current: string, posts: string[]): string {
  const header = current.match(FRONTMATTER_RE)?.[0].trimEnd();
  const text = [header, posts.join("\n\n---\n\n")].filter(Boolean).join("\n\n");
  return text ? text + "\n" : "";
}

export async function appendTimelineEntry(vault: Vault, timelineName: string, body: string, date = new Date(), baseDirectory = DASHBOARD_FOLDER): Promise<void> {
  const dir = timelineDir(timelineName, baseDirectory);
  await ensureVaultFolder(vault, dir);
  const path = `${dir}/${dayKey(date)}.md`;
  const now = new Date();
  const block = `${now.toISOString()}\nid: timeline-${crypto.randomUUID()}\n\n${body.trim()}`;
  const file = await getDayFile(vault, path);
  await vault.process(file, current => appendPost(current, block));
}

const pendingMoves = new WeakMap<Vault, Map<string, Promise<boolean>>>();

export async function moveCalendarEvent(vault: Vault, timelineName: string, postId: string, nextDate: string, baseDirectory = DASHBOARD_FOLDER, sourcePath?: string): Promise<boolean> {
  if (!DAY_RE.test(nextDate)) throw new Error(`Invalid Calendar event date: ${nextDate}`);
  const dir = timelineDir(timelineName, baseDirectory);
  let queue = pendingMoves.get(vault);
  if (!queue) {
    queue = new Map();
    pendingMoves.set(vault, queue);
  }
  const key = dir + "/" + postId;
  const previous = queue.get(key) ?? Promise.resolve(false);
  const move = previous.catch(() => false).then(() => moveEvent(vault, dir, postId, nextDate, sourcePath));
  queue.set(key, move);
  try {
    return await move;
  } finally {
    if (queue.get(key) === move) queue.delete(key);
  }
}

async function moveEvent(vault: Vault, dir: string, postId: string, nextDate: string, sourcePath?: string) {
  const prefix = `${dir}/`;
  const isDay = (path: string) => path.startsWith(prefix) && /^\d{4}-\d{2}-\d{2}\.md$/.test(path.slice(prefix.length));
  const source = sourcePath && isDay(sourcePath) ? vault.getAbstractFileByPath(sourcePath) : null;
  const files = sourcePath ? (source instanceof TFile ? [source] : []) : vault.getMarkdownFiles().filter(file => isDay(file.path));
  const path = `${dir}/${nextDate}.md`;
  const idLine = new RegExp(`^id:\\s*${postId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "mi");
  for (const file of files) {
    const original = blocks(await vault.read(file)).find(block => idLine.test(block));
    if (!original) continue;
    const moved = original
      .replace(/<!--\s*calendar-event:\s*\d{4}-\d{2}-\d{2}\s*-->/i, `<!-- calendar-event: ${nextDate} -->`)
      .replace(/(> \[!calendar\][^\n]*?·\s*)\d{4}-\d{2}-\d{2}/, `$1${nextDate}`);
    const originalPath = file.path;
    let inserted: TFile | undefined;
    if (originalPath !== path) {
      const target = await getDayFile(vault, path);
      await vault.process(target, current => {
        const existing = blocks(current).find(block => idLine.test(block));
        if (existing === moved) return current;
        if (existing) throw new Error("Calendar event changed at destination");
        inserted = target;
        return appendPost(current, moved);
      });
    }
    try {
      await vault.process(file, current => {
        const posts = blocks(current);
        const index = posts.indexOf(original);
        if (file.path !== originalPath || index < 0) throw new Error("Calendar event changed during move");
        if (originalPath === path) posts[index] = moved;
        else posts.splice(index, 1);
        return writeBlocks(current, posts);
      });
    } catch (error) {
      // Never undo a pre-existing copy, or overwrite edits made after our append.
      if (inserted && inserted.path === path) {
        try {
          await vault.process(inserted, current => {
            const posts = blocks(current);
            const index = posts.indexOf(moved);
            if (index < 0 || posts.lastIndexOf(moved) !== index) return current;
            posts.splice(index, 1);
            return writeBlocks(current, posts);
          });
        } catch (rollbackError) {
          console.error("Calendar: failed to roll back event move", rollbackError);
        }
      }
      throw error;
    }
    return true;
  }
  return false;
}
