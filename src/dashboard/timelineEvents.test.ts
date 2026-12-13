import { describe, expect, it, vi } from "vitest";
import { TFile, TFolder, type Vault } from "obsidian";
import { appendTimelineEntry, moveCalendarEvent, readTimelineEntriesForDay, sanitizeTimelineName } from "./timelineEvents";

function file(path: string): TFile {
  const result = new TFile();
  result.path = path;
  result.name = path.split("/").pop() ?? path;
  result.basename = result.name.replace(/\.md$/, "");
  result.extension = "md";
  return result;
}

function folder(path: string): TFolder {
  const result = new TFolder();
  result.path = path;
  result.name = path.split("/").pop() ?? path;
  return result;
}

function makeVault(initial: Record<string, string> = {}) {
  const contents = new Map(Object.entries(initial));
  const readPaths: string[] = [];
  const folders = new Set<string>();
  for (const path of contents.keys()) {
    const parts = path.split("/");
    for (let index = 1; index < parts.length; index++) folders.add(parts.slice(0, index).join("/"));
  }
  const vault = {
    adapter: {
      stat: async (path: string) => folders.has(path) ? { type: "folder" } : contents.has(path) ? { type: "file" } : null,
    },
    getAbstractFileByPath: (path: string) => folders.has(path) ? folder(path) : contents.has(path) ? file(path) : null,
    getMarkdownFiles: () => [...contents.keys()].filter((path) => path.endsWith(".md")).map(file),
    createFolder: async (path: string) => { folders.add(path); },
    create: async (path: string, content: string) => { contents.set(path, content); return file(path); },
    read: async (target: TFile) => { readPaths.push(target.path); return contents.get(target.path) ?? ""; },
    modify: async (target: TFile, content: string) => { contents.set(target.path, content); },
    process: async (target: TFile, fn: (content: string) => string) => { contents.set(target.path, fn(contents.get(target.path) ?? "")); },
  } as unknown as Vault;
  return { vault, contents, readPaths };
}

describe("Timeline activity events", () => {
  it("sanitizes Timeline names and appends entries to the selected day", async () => {
    const { vault, contents } = makeVault();
    const day = new Date(2026, 6, 23, 9, 0, 0);

    await appendTimelineEntry(vault, "My / Timeline", "Memo created", day);
    await appendTimelineEntry(vault, "My / Timeline", "Kanban moved", day);

    const content = contents.get("Dashboards/Timeline/My-Timeline/2026-07-23.md") ?? "";
    expect(sanitizeTimelineName("My / Timeline.md")).toBe("My-Timeline");
    expect(content).toContain("Memo created");
    expect(content).toContain("Kanban moved");
    expect(content).toContain("\n\n---\n\n");
  });

  it("gives activity posts distinct IDs even within the same millisecond", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 9, 12, 10));
      const { vault, contents } = makeVault();
      await appendTimelineEntry(vault, "Timeline", "First");
      await appendTimelineEntry(vault, "Timeline", "Second");
      const ids = [...[...contents.values()][0].matchAll(/^id: (.+)$/gm)].map(match => match[1]);
      expect(new Set(ids).size).toBe(2);
    } finally { vi.useRealTimers(); }
  });

  it("stores entries below the configured base directory", async () => {
    const { vault, contents } = makeVault();
    const day = new Date(2026, 6, 23, 9, 0, 0);

    await appendTimelineEntry(vault, "Timeline", "Custom root", day, "Workspace");

    expect(contents.get("Workspace/Timeline/Timeline/2026-07-23.md")).toContain("Custom root");
  });

  it("moves a calendar event to its new scheduled day", async () => {
    const oldPath = "Dashboards/Timeline/Timeline/2026-07-23.md";
    const { vault, contents } = makeVault({
      [oldPath]: "2026-07-23T01:00:00.000Z\nid: calendar-event-1\n\n<!-- calendar-event: 2026-07-23 -->\n> [!calendar] Event · 2026-07-23\n> Review\n",
    });

    await expect(moveCalendarEvent(vault, "Timeline", "calendar-event-1", "2026-07-25")).resolves.toBe(true);

    expect(contents.get(oldPath)).toBe("");
    const moved = contents.get("Dashboards/Timeline/Timeline/2026-07-25.md") ?? "";
    expect(moved).toContain("<!-- calendar-event: 2026-07-25 -->");
    expect(moved).toContain("Event · 2026-07-25");
  });

  it("keeps a future event on its scheduled day instead of duplicating its registration activity", async () => {
    const { vault } = makeVault({
      "Dashboards/Timeline/Timeline/2026-07-23.md": "2026-07-23T01:00:00.000Z\nid: memo-1\n\nMemo created\n",
      "Dashboards/Timeline/Timeline/2026-07-30.md": "2026-07-23T02:00:00.000Z\nid: event-1\n\n<!-- calendar-event: 2026-07-30 -->\n> Planned review\n",
      "Dashboards/Timeline/Timeline/2026-07-24.md": "2026-07-24T01:00:00.000Z\nid: other\n\nNot today\n",
    });

    const registrationDay = await readTimelineEntriesForDay(vault, "Timeline", "2026-07-23");
    const scheduledDay = await readTimelineEntriesForDay(vault, "Timeline", "2026-07-30");
    expect(registrationDay).toHaveLength(1);
    expect(registrationDay.join("\n")).toContain("Memo created");
    expect(registrationDay.join("\n")).not.toContain("Planned review");
    expect(scheduledDay).toHaveLength(1);
    expect(scheduledDay.join("\n")).toContain("Planned review");
  });

  it("reads only the requested day's file", async () => {
    const { vault, readPaths } = makeVault({
      "Dashboards/Timeline/Timeline/2026-07-23.md": "2026-07-23T01:00:00.000Z\nid: memo-1\n\nMemo created\n",
      "Dashboards/Timeline/Timeline/2026-07-30.md": "2026-07-23T02:00:00.000Z\nid: event-1\n\n<!-- calendar-event: 2026-07-30 -->\n> Planned review\n",
      "Dashboards/Timeline/Timeline/2020-01-01.md": "2020-01-01T01:00:00.000Z\nid: old\n\nOld activity\n",
    });

    const entries = await readTimelineEntriesForDay(vault, "Timeline", "2026-07-23");

    expect(entries).toHaveLength(1);
    expect(readPaths).toEqual(["Dashboards/Timeline/Timeline/2026-07-23.md"]);
  });
});

it("moves from the supplied event file without scanning older days or another Timeline", async () => {
  const source = "Work/Timeline/Tasks/2026-01-20.md";
  const { vault, readPaths, contents } = makeVault({
    "Work/Timeline/Tasks/2026-01-01.md": "older",
    [source]: "2026-01-20T01:00:00.000Z\nid: event\n\n<!-- calendar-event: 2026-01-20 -->\n> Review",
  });
  expect(await moveCalendarEvent(vault, "Other", "event", "2026-01-23", "Work", source)).toBe(false);
  expect(await moveCalendarEvent(vault, "Tasks", "event", "2026-01-23", "Work", source)).toBe(true);
  expect(readPaths).toEqual([source]);
  expect(contents.get("Work/Timeline/Tasks/2026-01-23.md")).toContain("calendar-event: 2026-01-23");
});

describe("calendar move conflicts", () => {
  const dir = "Work/Timeline/Tasks/";
  const source = dir + "2026-01-20.md";
  const target = dir + "2026-01-21.md";
  const event = "2026-01-20T01:00:00.000Z\nid: event\n\n<!-- calendar-event: 2026-01-20 -->\n> Review";
  const moved = event.replace("event: 2026-01-20", "event: 2026-01-21");
  const move = (vault: Vault, date = "2026-01-21") => moveCalendarEvent(vault, "Tasks", "event", date, "Work", source);

  it.each(["inserted", "preexisting", "edited"])("rolls back only our unchanged copy (%s)", async mode => {
    const header = "---\n---\n\n";
    const { vault, contents } = makeVault({ [source]: event, [target]: header + (mode === "preexisting" ? moved : "") });
    const process = vault.process.bind(vault);
    vi.spyOn(vault, "process").mockImplementation(async (file, fn) => {
      if (file.path === source) {
        contents.set(source, event + " changed");
        const current = contents.get(target)!.trimEnd();
        contents.set(target, current + (mode === "edited" ? " edited" : "") + "\n\n---\n\n2026-01-21T10:00:00.000Z\nid: another\n\nKeep");
      }
      return process(file, fn);
    });
    await expect(move(vault)).rejects.toThrow();
    expect(contents.get(source)).toContain("changed");
    expect(contents.get(target)).toContain("Keep");
    expect(contents.get(target)!.startsWith(header)).toBe(true);
    expect(contents.get(target)!.includes(moved)).toBe(mode !== "inserted");
  });

  it("serializes overlapping moves of the same event", async () => {
    const { vault, contents } = makeVault({ [source]: event });
    expect(await Promise.all([move(vault), move(vault, "2026-01-22")])).toEqual([true, false]);
    expect([...contents.values()].filter(text => text.includes("id: event"))).toHaveLength(1);
  });
});
