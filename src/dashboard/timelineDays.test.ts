import { describe, expect, it, vi } from "vitest";
import { TFile, type Vault } from "obsidian";
import { loadQuestionHistory, loadTimelinePage, watchTimeline } from "./timelineDays";

const dir = "Work/Timeline/Daily";
function fixture(count = 100) {
  const files = Array.from({ length: count }, (_, index) => {
    const when = new Date(2026, 0, index + 1, 12);
    const basename = [when.getFullYear(), String(when.getMonth() + 1).padStart(2, "0"), String(when.getDate()).padStart(2, "0")].join("-");
    return Object.assign(new TFile(), {
      basename, name: basename + ".md", path: dir + "/" + basename + ".md",
      stat: { mtime: when.getTime() }, text: when.toISOString() + "\nid: p" + index + "\n\nPost " + index,
    });
  });
  const callbacks = new Map<string, (file: TFile, old?: string) => void>();
  const read = vi.fn(async (file: typeof files[number]) => file.text);
  const vault = {
    getFolderByPath: () => ({ children: files.filter(file => file.path.startsWith(dir + "/")) }),
    cachedRead: read,
    getAbstractFileByPath: (path: string) => files.find(file => file.path === path),
    read: async (file: typeof files[number]) => file.text,
    on: (key: string, callback: (file: TFile, old?: string) => void) => {
      callbacks.set(key, callback);
      return key;
    },
    offref: (key: string) => callbacks.delete(key),
  } as unknown as Vault;
  let days: Parameters<typeof loadTimelinePage>[0] = [];
  const changed = vi.fn();
  const stop = watchTimeline(vault, dir, next => { days = next; changed(); });
  const emit = (key: string, file: TFile, old?: string) => callbacks.get(key)!(file, old);
  return { files, vault, read, callbacks, stop, emit, changed, days: () => days };
}

describe("Timeline day reads", () => {
  it("bounds the initial page and reuses previous reads while paginating and searching", async () => {
    const { read, days } = fixture();
    const first = await loadTimelinePage(days(), 20);
    expect(first?.posts.map(post => post.id)).toEqual(Array.from({ length: 20 }, (_, i) => "p" + (80 + i)));
    expect(first?.hasMore).toBe(true);
    expect(read.mock.calls.length).toBeLessThan(40);
    expect((await loadTimelinePage(days(), 40))?.posts[0].id).toBe("p60");
    expect((await loadTimelinePage(days(), 20, post => post.content === "Post 0"))?.posts[0].id).toBe("p0");
    expect(read).toHaveBeenCalledTimes(100);
  });

  it("needs only one file when today contains more than a page", async () => {
    const { files, days, read } = fixture();
    files[99].text = Array.from({ length: 25 }, (_, i) => files[99].text.replace("id: p99", "id: busy" + i)).join("\n\n---\n\n");
    expect((await loadTimelinePage(days(), 20))?.posts).toHaveLength(20);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("keeps the entire cross-day thread, including old replies under a recently edited root", async () => {
    const { files, days, emit } = fixture();
    for (const i of [40, 99]) files[i].text = files[i].text.replace("\n\n", "\nroot-id: p0\nreply-to: p0\n\n");
    const ids = async () => (await loadTimelinePage(days(), 1))?.posts.map(post => post.id);
    expect(await ids()).toEqual(["p0", "p40", "p99"]);
    files[0].stat.mtime = files[99].stat.mtime + 86400000;
    emit("modify", files[0]);
    expect(await ids()).toEqual(["p0", "p40", "p99"]);
  });

  it("shares in-flight reads, ignores unrelated Vault activity and invalidates only the changed day", async () => {
    const { files, vault, read, days, emit, changed, callbacks, stop } = fixture(10);
    let calendar: ReturnType<typeof days> = [];
    const detach = watchTimeline(vault, dir, next => { calendar = next; });
    const readAll = () => Promise.all(calendar.map(day => day.read()));
    await Promise.all([readAll(), loadTimelinePage(days(), 20)]);
    expect(read).toHaveBeenCalledTimes(10);
    for (const path of ["Note.md", dir + "/other.md", dir + "/attachments/2026-01-02.md", dir + "2/2026-01-02.md"]) {
      emit("modify", Object.assign(new TFile(), { path }));
    }
    expect(changed).toHaveBeenCalledTimes(1);
    files[4].text = files[4].text.replace("Post 4", "Edited");
    emit("modify", files[4]);
    expect((await readAll()).flat().some(post => post.content === "Edited")).toBe(true);
    expect(read).toHaveBeenCalledTimes(11);
    stop();
    expect(callbacks.size).toBe(4);
    detach();
    expect(callbacks.size).toBe(0);
  });

  it("tracks moves in and out, deletions and creation", async () => {
    const { files, days, emit } = fixture(2);
    const moved = files[1];
    const path = moved.path;
    moved.path = "Other/" + moved.name;
    emit("rename", moved, path);
    expect(days()).toHaveLength(1);
    moved.path = path;
    emit("rename", moved, "Other/" + moved.name);
    expect(days()).toHaveLength(2);
    files.pop();
    emit("delete", moved);
    expect(days()).toHaveLength(1);
    files.push(moved);
    emit("create", moved);
    expect(days()).toHaveLength(2);
  });

  it("uses watched days for AI while checking the latest version of the question", async () => {
    const { vault, files, days, read } = fixture();
    files[99].text = files[99].text.replace("\n\n", "\nroot-id: p96\nreply-to: p96\n\n");
    const page = await loadTimelinePage(days(), 20);
    const question = page!.posts.find(post => post.id === "p99")!;
    const initialReads = read.mock.calls.length;
    files[99].text = files[99].text.replace("Post 99", "@ai updated");
    const history = await loadQuestionHistory(vault, dir, question);
    expect(history.find(post => post.id === "p99")?.content).toBe("@ai updated");
    expect(history.find(post => post.id === "p96")).toBeDefined();
    expect(read).toHaveBeenCalledTimes(initialReads);
  });

  it("retries failed reads and stops a superseded search", async () => {
    const { days, read } = fixture();
    read.mockRejectedValueOnce(new Error("offline"));
    await expect(loadTimelinePage(days(), 20)).rejects.toThrow("offline");
    expect((await loadTimelinePage(days(), 20))?.posts).toHaveLength(20);
    const before = read.mock.calls.length;
    expect(await loadTimelinePage(days(), 20, () => true, () => true)).toBeNull();
    expect(read).toHaveBeenCalledTimes(before);
  });
});
