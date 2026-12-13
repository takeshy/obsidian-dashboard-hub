import { describe, expect, it } from "vitest";
import { type App, TFile, TFolder } from "obsidian";
import { saveWithTaskAttachments } from "./kanbanAttachments";

const upload = (name: string) => ({ name, arrayBuffer: async () => new Uint8Array([1, 2]).buffer }) as File;

function fixture() {
  const note = Object.assign(new TFile(), { path: "Task.md", text: "" });
  const files = new Map<string, TFolder | TFile>([
    [note.path, note], ["Attachments", new TFolder()], ["Attachments/Task", new TFolder()],
    ["Attachments/Task/existing.png", new TFile()],
  ]);
  const data = new Map<string, ArrayBuffer>();
  const app = {
    vault: {
      getAbstractFileByPath: (path: string) => files.get(path),
      createBinary: async (path: string, bytes: ArrayBuffer) => {
        if (files.has(path) || path.endsWith("bad.png")) throw new Error("copy failed");
        const file = Object.assign(new TFile(), { path, stat: { mtime: 1, size: bytes.byteLength } });
        files.set(path, file);
        data.set(path, bytes);
        return file;
      },
      read: async () => note.text,
      readBinary: async (file: TFile) => data.get(file.path),
    },
    fileManager: { trashFile: async (file: TFile) => files.delete(file.path) },
  } as unknown as App;
  return { app, files, note, data };
}

describe("task attachment rollback", () => {
  it("cleans up only this attempt on conflict and reuses the same names on retry", async () => {
    const { app, note, files } = fixture();
    const input = [upload("existing.png"), upload("added.png")];
    await expect(saveWithTaskAttachments(app, note, input, async () => { throw new Error("conflict"); })).rejects.toThrow("conflict");
    expect(files.has("Attachments/Task/existing.png")).toBe(true);
    expect(files.has("Attachments/Task/existing 2.png")).toBe(false);
    expect(files.has("Attachments/Task/added.png")).toBe(false);
    await saveWithTaskAttachments(app, note, input, async stored => {
      expect(stored.map(item => item.path)).toEqual(["Attachments/Task/existing 2.png", "Attachments/Task/added.png"]);
    });
    expect(files.has("Attachments/Task/added.png")).toBe(true);
  });

  it("cleans up partial copies when a later upload fails", async () => {
    const { app, note, files } = fixture();
    await expect(saveWithTaskAttachments(app, note, [upload("ok.png"), upload("bad.png")], async () => {})).rejects.toThrow("copy failed");
    expect(files.has("Attachments/Task/ok.png")).toBe(false);
  });

  it("retains files that were edited, replaced or linked before the conflict", async () => {
    const { app, note, files, data } = fixture();
    await expect(saveWithTaskAttachments(app, note, ["a", "b", "c"].map(upload), async ([a, b, c]) => {
      data.set(a.path, new Uint8Array([7, 8]).buffer);
      files.set(b.path, new TFile());
      note.text = "[[" + c.path + "]]";
      throw new Error("conflict");
    })).rejects.toThrow("conflict");
    for (const name of ["a", "b", "c"]) expect(files.has("Attachments/Task/" + name)).toBe(true);
  });
});
