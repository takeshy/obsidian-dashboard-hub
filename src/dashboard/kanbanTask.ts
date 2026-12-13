import { parseYaml, stringifyYaml } from "obsidian";
import { EditConflict } from "./editConflict";

export const TASK_DETAILS_START = "<!-- dashboard-hub:task-details:start -->";
export const TASK_DETAILS_END = "<!-- dashboard-hub:task-details:end -->";

export interface KanbanChecklistItem {
  text: string;
  completed: boolean;
}

export interface KanbanAttachment {
  path: string;
  label: string;
}

export interface KanbanTaskBody {
  description: string;
  checklist: KanbanChecklistItem[];
  attachments: KanbanAttachment[];
}

const escapeWikiLabel = (value: string) => value.replace(/[\\|\]]/g, "-").trim();

export function parseKanbanTaskBody(content: string): KanbanTaskBody {
  const start = content.indexOf(TASK_DETAILS_START);
  const end = start >= 0 ? content.indexOf(TASK_DETAILS_END, start + TASK_DETAILS_START.length) : -1;
  if (start < 0 || end < 0) return { description: content.trim(), checklist: [], attachments: [] };

  const managed = content.slice(start + TASK_DETAILS_START.length, end);
  const checklist = Array.from(managed.matchAll(/^\s*- \[([ xX])\]\s+(.+?)\s*$/gm)).map((match) => ({
    completed: match[1].toLowerCase() === "x",
    text: match[2].trim(),
  }));
  const attachments = Array.from(managed.matchAll(/^\s*- \[\[([^\]|]+)(?:\|([^\]]+))?\]\]\s*$/gm)).map((match) => ({
    path: match[1].trim(),
    label: (match[2] || match[1].split("/").pop() || match[1]).trim(),
  }));
  const description = `${content.slice(0, start)}${content.slice(end + TASK_DETAILS_END.length)}`.trim();
  return { description, checklist, attachments };
}

export function serializeKanbanTaskBody(task: KanbanTaskBody): string {
  const sections: string[] = [];
  if (task.checklist.length > 0) {
    sections.push("## Checklist\n" + task.checklist
      .filter((item) => item.text.trim())
      .map((item) => `- [${item.completed ? "x" : " "}] ${item.text.trim()}`)
      .join("\n"));
  }
  if (task.attachments.length > 0) {
    sections.push("## Attachments\n" + task.attachments
      .filter((item) => item.path.trim())
      .map((item) => `- [[${item.path.trim()}|${escapeWikiLabel(item.label) || item.path.split("/").pop()}]]`)
      .join("\n"));
  }
  const description = task.description.trim();
  if (sections.length === 0) return description ? `${description}\n` : "";
  return [description, TASK_DETAILS_START, sections.join("\n\n"), TASK_DETAILS_END]
    .filter(Boolean)
    .join("\n\n") + "\n";
}

function taskHeader(content: string) {
  return content.match(/^---[ \t]*\r?\n((?:[^\n]*\n)*?)---[ \t]*(?:\r?\n|$)/);
}

export function contentWithoutFrontmatter(content: string) {
  return content.slice(taskHeader(content)?.[0].length ?? 0).trim();
}

/** Replace only a task note's Markdown body while retaining its frontmatter verbatim. */
export function replaceKanbanTaskBody(content: string, task: KanbanTaskBody): string {
  return joinTaskNote(taskHeader(content)?.[0] ?? "", serializeKanbanTaskBody(task));
}

function joinTaskNote(frontmatter: string, body: string) {
  const separator = frontmatter && !frontmatter.endsWith("\n") ? "\n" : "";
  return frontmatter + separator + body;
}

export function isCompletionColumn(value: string, label: string): boolean {
  const names = [value, label].map(name => (name ?? "").trim().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""));
  if (names.some(name => /未完了|未終了|未済|\bnot[\s_-]+(?:done|completed?|finished)\b/i.test(name))) return false;
  return names.some(name => /^(done|complete|completed|finished|完了|終了|済|完了済み?)$/i.test(name));
}

export function isBoardCompletion(
  columns: { value: string; label: string }[], status: string, configured?: string,
): boolean {
  const column = columns.find(item => item.value === status);
  if (!column || !status) return false;
  return configured == null ? isCompletionColumn(status, column.label) : configured === status;
}

export function taskProperties(content: string): Record<string, unknown> {
  const header = taskHeader(content);
  const fields: unknown = header ? parseYaml(header[1]) ?? {} : {};
  if (typeof fields !== "object" || !fields || Array.isArray(fields)) throw new Error("Invalid task frontmatter");
  return fields as Record<string, unknown>;
}

/** Run inside Vault.process so the conflict check covers both body and properties. */
export function editTaskNote(
  original: string, current: string, task: KanbanTaskBody,
  update: (fields: Record<string, unknown>) => void,
): string {
  if (original !== current) throw new EditConflict();
  const fields = taskProperties(current);
  const before = JSON.stringify(fields);
  update(fields);
  const oldHeader = taskHeader(current)?.[0] ?? "";
  const newHeader = before === JSON.stringify(fields) ? oldHeader
    : "---\n" + stringifyYaml(fields).trimEnd() + "\n---\n";
  const previous = current.slice(oldHeader.length);
  const body = serializeKanbanTaskBody(task);
  const unchanged = body === serializeKanbanTaskBody(parseKanbanTaskBody(previous));
  if (unchanged) return newHeader + previous;
  return joinTaskNote(newHeader, body);
}
