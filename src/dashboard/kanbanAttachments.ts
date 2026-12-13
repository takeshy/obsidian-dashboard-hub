import type { App, TFile } from "obsidian";
import { ensureVaultFolder } from "./dashboardFile";
import type { KanbanAttachment } from "./kanbanTask";

// Strip characters that are illegal in vault file names so a typed card title
// can be used as the note's file name.
export function sanitizeFileName(name: string): string {
  return name
    .replace(/[\\/:*?"<>|#^[\]]/g, "")
    .replace(/\s+/g, " ")
    .replace(/^\.+/, "")
    .trim();
}

/** Keep the rollback boundary around the body write, before any subsequent rename. */
export async function saveWithTaskAttachments(
  app: App, note: TFile, files: File[], save: (attachments: KanbanAttachment[]) => Promise<unknown>,
): Promise<void> {
  if (!files.length) {
    await save([]);
    return;
  }
  const notePath = note.path;
  const created: { file: TFile; path: string; mtime: number; size: number; source: File }[] = [];
  try {
    const slash = notePath.lastIndexOf("/");
    const noteFolder = slash >= 0 ? notePath.slice(0, slash) : "";
    const noteName = notePath.slice(slash + 1).replace(/\.md$/i, "");
    const attachmentFolder = [noteFolder, "Attachments", sanitizeFileName(noteName)].filter(Boolean).join("/");
    await ensureVaultFolder(app.vault, attachmentFolder);
    const stored = [];
    for (const source of files) {
      const rawName = source.name.replace(/[\\/:*?"<>|#[\]]/g, "-").trim() || "attachment";
      const dot = rawName.lastIndexOf(".");
      const stem = dot > 0 ? rawName.slice(0, dot) : rawName;
      const extension = dot > 0 ? rawName.slice(dot) : "";
      let target = `${attachmentFolder}/${rawName}`;
      for (let index = 2; app.vault.getAbstractFileByPath(target); index += 1) {
        target = `${attachmentFolder}/${stem} ${index}${extension}`;
      }
      const file = await app.vault.createBinary(target, await source.arrayBuffer());
      created.push({ file, path: target, mtime: file.stat.mtime, size: file.stat.size, source });
      stored.push({ path: target, label: source.name });
    }
    await save(stored);
  } catch (error) {
    const { vault } = app;
    for (const { file, path, mtime, size, source } of created) {
      try {
        const unchanged = () => vault.getAbstractFileByPath(path) === file && file.path === path
          && file.stat.mtime === mtime && file.stat.size === size;
        if (!unchanged()) continue;
        // A write can fail after committing. Leave any referenced copy in place.
        if (vault.getAbstractFileByPath(note.path) === note && (await vault.read(note)).includes(path)) continue;
        const original = new Uint8Array(await source.arrayBuffer());
        const current = new Uint8Array(await vault.readBinary(file));
        if (original.length !== current.length || !original.every((byte, i) => byte === current[i])) continue;
        if (unchanged()) await app.fileManager.trashFile(file);
      } catch (cleanupError) {
        console.error("Kanban: failed to clean up attachment", cleanupError);
      }
    }
    throw error;
  }
}
