import { useEffect, useState } from "react";
import { TFile, type TAbstractFile, type Vault } from "obsidian";
import { selectTimelineThreads, splitPosts, type TimelinePost } from "./timelineThreads";

const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.md$/;
const BATCH_SIZE = 8;

interface TimelineDay {
  path: string;
  latest: number;
  read: () => Promise<TimelinePost[]>;
}

function timelineDay(vault: Vault, file: TFile): TimelineDay {
  const path = file.path;
  // A rescheduled event can be newer than the date in its filename.
  const endOfDay = Date.parse(file.basename + "T23:59:59.999");
  let pending: Promise<TimelinePost[]> | undefined;
  return {
    path,
    latest: Math.max(endOfDay, file.stat.mtime),
    read: () => pending ??= vault.cachedRead(file)
      .then(content => splitPosts(content, path, file))
      .catch(error => { pending = undefined; throw error; }),
  };
}

type Listener = (days: TimelineDay[]) => void;

function snapshotDays(vault: Vault, dir: string, cache = new WeakMap<TFile, TimelineDay>()) {
  const days: TimelineDay[] = [];
  for (const file of vault.getFolderByPath(dir)?.children ?? []) {
    if (!(file instanceof TFile) || !DAY_FILE.test(file.name)) continue;
    let day = cache.get(file);
    if (!day) {
      day = timelineDay(vault, file);
      cache.set(file, day);
    }
    days.push(day);
  }
  return days.sort((a, b) => b.latest - a.latest);
}

function createWatcher(vault: Vault, dir: string) {
  const listeners = new Set<Listener>();
  const cache = new WeakMap<TFile, TimelineDay>();
  const snapshot = () => snapshotDays(vault, dir, cache);
  let days = snapshot();
  const relevant = (path: string) => path === dir || dir.startsWith(path + "/")
    || (path.startsWith(dir + "/") && DAY_FILE.test(path.slice(dir.length + 1)));
  const changed = (file: TAbstractFile, oldPath?: string) => {
    if (!relevant(file.path) && !(oldPath && relevant(oldPath))) return;
    if (file instanceof TFile) cache.delete(file);
    days = snapshot();
    for (const notify of listeners) notify(days);
  };
  const refs = [
    vault.on("create", changed), vault.on("modify", changed),
    vault.on("delete", changed), vault.on("rename", changed),
  ];
  return { listeners, current: () => days, close: () => refs.forEach(ref => vault.offref(ref)) };
}

const watchers = new WeakMap<Vault, Map<string, ReturnType<typeof createWatcher>>>();

/** Share reads (including in-flight reads) while any widget uses this Timeline. */
export function watchTimeline(vault: Vault, dir: string, listen: Listener): () => void {
  let byDir = watchers.get(vault);
  if (!byDir) {
    byDir = new Map();
    watchers.set(vault, byDir);
  }
  let watcher = byDir.get(dir);
  if (!watcher) {
    watcher = createWatcher(vault, dir);
    byDir.set(dir, watcher);
  }
  watcher.listeners.add(listen);
  listen(watcher.current());
  return () => {
    watcher.listeners.delete(listen);
    if (!watcher.listeners.size) {
      watcher.close();
      byDir.delete(dir);
    }
  };
}

const EMPTY_DAYS: TimelineDay[] = [];

export function useTimelineDays(vault: Vault | undefined, dir: string) {
  const [snapshot, setSnapshot] = useState<{ vault: Vault; dir: string; days: TimelineDay[] }>();
  useEffect(() => {
    if (vault) return watchTimeline(vault, dir, days => setSnapshot({ vault, dir, days }));
  }, [vault, dir]);
  return snapshot && snapshot.vault === vault && snapshot.dir === dir ? snapshot.days : EMPTY_DAYS;
}

export async function loadTimelinePage(
  days: TimelineDay[], limit: number, matches?: (post: TimelinePost) => boolean,
  cancelled: () => boolean = () => false,
) {
  const posts: TimelinePost[] = [];
  const seen = new Set<string>();
  const missing = new Set<string>();
  const filter = matches ?? (() => true);
  let nextCheck = 1;
  for (let i = 0; i < days.length;) {
    if (cancelled()) return null;
    // A busy day can fill the first page on its own.
    const end = i + (i === 0 && !matches ? 1 : BATCH_SIZE);
    const batch = await Promise.all(days.slice(i, end).map(day => day.read()));
    i = end;
    for (const entries of batch) {
      for (const post of entries) {
        posts.push(post);
        if (matches) continue;
        seen.add(post.id);
        missing.delete(post.id);
        // Legacy replies may point to another reply without naming their root.
        const parent = post.rootId !== post.id ? post.rootId : post.replyTo;
        if (parent && !seen.has(parent)) missing.add(parent);
      }
    }
    // Even an old matching reply can promote a newer thread into a search result.
    if (matches || !days[end] || missing.size || end < nextCheck) continue;
    // Space out sorts on long histories. Keep a lookahead thread for "Load older".
    nextCheck = Math.max(end + BATCH_SIZE, end * 2);
    const page = selectTimelineThreads(posts, limit, filter);
    if (!page.hasMore || !page.posts.length) continue;
    // A recently edited old root may have intervening replies in unread days.
    if (page.posts.every(post => Date.parse(post.createdAt) > days[end].latest)) return page;
  }
  return selectTimelineThreads(posts, limit, filter);
}

/** Re-read the just-written question. Reuse watched days back to its root,
 * including intermediate replies and legacy chains without explicit root IDs. */
export async function loadQuestionHistory(vault: Vault, dir: string, question: TimelinePost) {
  if (!question.sourcePath.startsWith(dir + "/") || !DAY_FILE.test(question.sourcePath.slice(dir.length + 1))) return [];
  const file = vault.getAbstractFileByPath(question.sourcePath);
  if (!(file instanceof TFile)) return [];
  const posts = splitPosts(await vault.read(file), file.path, file);
  const saved = posts.find(post => post.id === question.id);
  if (!saved || saved.deleted) return [];
  const byId = new Map(posts.map(post => [post.id, post]));
  const days = watchers.get(vault)?.get(dir)?.current() ?? snapshotDays(vault, dir);
  let root = saved;
  const visited = new Set<string>();
  for (let i = 0; i < days.length;) {
    while (root.replyTo || root.rootId !== root.id) {
      const parent = byId.get(root.rootId !== root.id ? root.rootId : root.replyTo);
      if (!parent || visited.has(parent.id)) break;
      visited.add(parent.id);
      root = parent;
    }
    const cutoff = root.replyTo || root.rootId !== root.id ? -Infinity : Date.parse(root.createdAt);
    const batch: TimelineDay[] = [];
    while (i < days.length && batch.length < BATCH_SIZE && !(days[i].latest < cutoff)) {
      const day = days[i++];
      if (day.path !== file.path) batch.push(day);
    }
    if (!batch.length) break;
    for (const entries of await Promise.all(batch.map(day => day.read()))) {
      for (const entry of entries) {
        posts.push(entry);
        byId.set(entry.id, entry);
      }
    }
  }
  return posts;
}
