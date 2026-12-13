import { describe, expect, it } from "vitest";
import { TFile, type App } from "obsidian";
import { searchMemoFiles, memoPathFor, parseMemoFile, readMemos, serializeMemoFile, changeMemo, watchMemoFiles, listMemoFiles } from "./memo";

function file(path: string): TFile {
  const f = new TFile();
  f.path = path;
  f.basename = path.replace(/\.md$/, "").split("/").pop() ?? path;
  return f;
}

function makeApp(initialFiles: Record<string, string> = {}) {
  const files = new Map(Object.entries(initialFiles));
  const folders = new Set<string>();
  const app = {
    vault: {
      getAbstractFileByPath: (path: string) => (files.has(path) ? file(path) : null),
      createFolder: async (path: string) => {
        folders.add(path);
      },
      cachedRead: async (f: TFile) => files.get(f.path) ?? "",
      create: async (path: string, content: string) => {
        if (files.has(path)) throw new Error("exists");
        files.set(path, content);
        return file(path);
      },
      process: async (f: TFile, update: (current: string) => string) => {
        files.set(f.path, update(files.get(f.path)!));
      },
    },
  } as unknown as App;
  return { app, files };
}

describe("memo file format", () => {
  it("round-trips memos without quotes", () => {
    const content = serializeMemoFile("Books/sample.epub", [{
      id: "1",
      createdAt: "2026-07-04T12:00:00.000Z",
      text: "読了",
    }]);

    expect(parseMemoFile(content).memos).toEqual([{
      id: "1",
      createdAt: "2026-07-04T12:00:00.000Z",
      text: "読了",
    }]);
  });

  it("round-trips memos with selected quote relations", () => {
    const content = serializeMemoFile("Books/sample.epub", [{
      id: "1",
      createdAt: "2026-07-04T12:00:00.000Z",
      quote: "selected\ntext",
      quoteAnchor: "page=3",
      quotePrefix: "before",
      quoteSuffix: "after",
      text: "note body",
    }]);

    expect(parseMemoFile(content).memos[0]).toMatchObject({
      id: "1",
      createdAt: "2026-07-04T12:00:00.000Z",
      quote: "selected\ntext",
      quoteAnchor: "page=3",
      quotePrefix: "before",
      quoteSuffix: "after",
      text: "note body",
    });
    expect(content).toContain("anchor: page=3");
    expect(content).toContain("quote-prefix: before");
    expect(content).toContain("---\nsource: Books/sample.epub\n---\n");
  });
});

describe("memoPathFor", () => {
  it("keeps short, legal file names as-is", () => {
    expect(memoPathFor("Books/sample.epub")).toBe("Dashboards/Memos/Books_sample.epub.md");
  });

  it("uses the configured base directory", () => {
    expect(memoPathFor("Books/sample.epub", "Workspace")).toBe("Workspace/Memos/Books_sample.epub.md");
  });

  it("strips characters that are illegal in file names", () => {
    const path = memoPathFor('weird:name*with?illegal"chars<>|.epub');
    expect(path).not.toMatch(/[:*?"<>|]/);
    expect(path.startsWith("Dashboards/Memos/")).toBe(true);
    expect(path.endsWith(".md")).toBe(true);
  });

  it("truncates very long source paths instead of producing an oversized file name", () => {
    const longTitle = "あ".repeat(300) + ".epub";
    const path = memoPathFor(longTitle);
    const baseName = path.slice("Dashboards/Memos/".length, -".md".length);
    expect(baseName.length).toBeLessThanOrEqual(100);
  });
});

describe("memo file collision handling", () => {
  it("reads and writes below the configured base directory", async () => {
    const { app, files } = makeApp();
    const values = [{ id: "1", createdAt: "2026-07-04T12:00:00.000Z", text: "custom" }];
    await changeMemo(app, "Books/sample.epub", { after: values[0] }, "Workspace");

    expect([...files.keys()]).toEqual(["Workspace/Memos/Books_sample.epub.md"]);
    await expect(readMemos(app, "Books/sample.epub", "Workspace")).resolves.toEqual(values);
  });

  it("reuses the same file across writes and reads for one source", async () => {
    const { app, files } = makeApp();
    await changeMemo(app, "Books/sample.epub", { after: { id: "1", createdAt: "2026-07-04T12:00:00.000Z", text: "first" } });
    expect([...files.keys()]).toEqual(["Dashboards/Memos/Books_sample.epub.md"]);

    const memos = await readMemos(app, "Books/sample.epub");
    expect(memos).toEqual([{ id: "1", createdAt: "2026-07-04T12:00:00.000Z", text: "first" }]);
  });

  it("appends a sequence number when two different sources sanitize to the same base name", async () => {
    const { app, files } = makeApp();
    // ":" and "?" both sanitize to "_", so these two distinct sources collide on the same base name.
    await changeMemo(app, "Notes/idea:1.md", { after: { id: "1", createdAt: "2026-07-04T12:00:00.000Z", text: "from colon" } });
    await changeMemo(app, "Notes/idea?1.md", { after: { id: "2", createdAt: "2026-07-04T12:00:00.000Z", text: "from question mark" } });

    expect([...files.keys()].sort()).toEqual([
      "Dashboards/Memos/Notes_idea_1.md (1).md",
      "Dashboards/Memos/Notes_idea_1.md.md",
    ]);

    expect(await readMemos(app, "Notes/idea:1.md")).toMatchObject([{ text: "from colon" }]);
    expect(await readMemos(app, "Notes/idea?1.md")).toMatchObject([{ text: "from question mark" }]);

    // Writing again for the first source must not create yet another file.
    await changeMemo(app, "Notes/idea:1.md", { before: (await readMemos(app, "Notes/idea:1.md"))[0], after: { id: "1", createdAt: "2026-07-04T12:00:00.000Z", text: "from colon updated" } });
    expect(files.size).toBe(2);
  });
});

describe("MemoList search", () => {
  const row = {
    file: file("Memos/book.md"), source: "Books/Example.pdf",
    memos: [
      { id: "a", createdAt: "2026-01-01", text: "本文のKeyword", quote: "keyword" },
      { id: "b", createdAt: "2026-01-02", text: "other", quote: "長い引用".repeat(50) + "KEYWORD" },
      { id: "c", createdAt: "2026-01-03", text: "latest" },
    ],
  };

  it("finds body and quote matches once per memo and previews the matching passage", () => {
    const matches = searchMemoFiles([row], " keyword ");
    expect(matches.map(match => match.memoId)).toEqual(["a", "b"]);
    expect(matches[0].preview).toBe("本文のKeyword");
    expect(matches[1].preview).toContain("KEYWORD");
    expect(matches[1].preview!.length).toBeLessThan(30);
    expect(searchMemoFiles([row], "引用")[0].memoId).toBe("b");
    expect(searchMemoFiles([row], "missing")).toHaveLength(0);
  });

  it("keeps the document listing for empty, filename and path searches", () => {
    for (const term of [" ", "example.PDF", "books/"]) {
      expect(searchMemoFiles([row], term)).toEqual([{ row }]);
    }
  });
});



describe("concurrent reading memos", () => {
  const source = "Book.pdf";
  const path = memoPathFor(source);
  const original = { id: "1", createdAt: "2026-01-01T12:00:00.000Z", text: "first" };
  const other = { ...original, id: "2", text: "from another window" };

  it("preserves intervening additions and removes only the intended memo", async () => {
    const { app } = makeApp({ [path]: serializeMemoFile(source, [original, other]) });
    const edit = { ...original, text: "edited" };
    await changeMemo(app, source, { before: original, after: edit });
    expect(await readMemos(app, source)).toEqual([edit, other]);
    await changeMemo(app, source, { before: edit });
    expect(await readMemos(app, source)).toEqual([other]);
  });

  it("refuses stale updates and deletes of the same memo", async () => {
    const { app, files } = makeApp({ [path]: serializeMemoFile(source, [{ ...original, text: "remote" }]) });
    const saved = files.get(path);
    await expect(changeMemo(app, source, { before: original, after: { ...original, text: "local" } })).rejects.toThrow();
    await expect(changeMemo(app, source, { before: original })).rejects.toThrow();
    expect(files.get(path)).toBe(saved);
  });
});

it("merges two first writes and preserves Markdown separators in memo text", async () => {
  const { app } = makeApp();
  const first = { id: "1", createdAt: "2026-01-01T12:00:00.000Z", text: "a\n\n---\n\nb" };
  const second = { ...first, id: "2", text: "another" };
  await Promise.all([first, second].map(after => changeMemo(app, "Book", { after })));
  expect(await readMemos(app, "Book")).toEqual([first, second]);
});

it("ignores unrelated paths, handles collision suffixes and refreshes only changed MemoList entries", async () => {
  const callbacks = new Map<string, (file: TFile, old?: string) => void>();
  const files = ["Book.pdf", "B.pdf"].map(source => Object.assign(file(memoPathFor(source)), { stat: { mtime: 0 } }));
  const reads: string[] = [];
  const app = { vault: {
    on: (name: string, callback: (file: TFile, old?: string) => void) => { callbacks.set(name, callback); return name; },
    offref: (key: string) => callbacks.delete(key),
    getMarkdownFiles: () => files,
    cachedRead: async (f: TFile) => { reads.push(f.path); return ""; },
  } } as unknown as App;
  const changed: string[] = [];
  const stop = watchMemoFiles(app, undefined, "Book.pdf", f => changed.push(f.path));
  callbacks.get("modify")!(file("Other.md"));
  callbacks.get("modify")!(files[1]);
  callbacks.get("create")!(file("Dashboards/Memos/Book.pdf (2).md"));
  callbacks.get("rename")!(file("Other.md"), files[0].path);
  expect(changed).toEqual(["Dashboards/Memos/Book.pdf (2).md", "Other.md"]);
  stop();
  expect(callbacks.size).toBe(0);
  const cache = new WeakMap();
  watchMemoFiles(app, undefined, undefined, f => cache.delete(f));
  await listMemoFiles(app, undefined, cache);
  callbacks.get("modify")!(files[1]);
  await listMemoFiles(app, undefined, cache);
  expect(reads).toEqual([files[0].path, files[1].path, files[1].path]);
});

it("reads and edits the selected MemoList file even if another file has the same source", async () => {
  const source = "Docs/report.pdf";
  const legacy = "Dashboards/Memos/old name.md";
  const original = { id: "a", createdAt: "2026-01-01T12:00:00.000Z", text: "first" };
  const other = { ...original, id: "b", text: "second" };
  const { app, files } = makeApp({ [legacy]: serializeMemoFile(source, [original]), [memoPathFor(source)]: serializeMemoFile(source, [other]) });
  const selected = file(legacy);
  expect(await readMemos(app, source, undefined, selected)).toEqual([original]);
  await changeMemo(app, source, { before: original, after: { ...original, text: "updated" } }, undefined, selected);
  expect(parseMemoFile(files.get(legacy)!).memos[0].text).toBe("updated");
  expect(await readMemos(app, source)).toEqual([other]);
  files.delete(legacy);
  await expect(changeMemo(app, source, { after: original }, undefined, selected)).rejects.toThrow();
  expect(files.size).toBe(1);
});
