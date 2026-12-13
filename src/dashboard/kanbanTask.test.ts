import { describe, expect, it, vi } from "vitest";
import {
  isCompletionColumn, editTaskNote, isBoardCompletion,
  parseKanbanTaskBody,
  replaceKanbanTaskBody,
  serializeKanbanTaskBody,
} from "./kanbanTask";

describe("kanban task details", () => {
  it("round trips description, checklist and attachments", () => {
    const task = {
      description: "Context",
      checklist: [{ text: "Review", completed: true }, { text: "Send", completed: false }],
      attachments: [{ path: "Tasks/Attachments/spec.pdf", label: "spec.pdf" }],
    };
    expect(parseKanbanTaskBody(serializeKanbanTaskBody(task))).toEqual(task);
  });

  it("preserves legacy note content as the description", () => {
    expect(parseKanbanTaskBody("Existing note\n")).toEqual({ description: "Existing note", checklist: [], attachments: [] });
  });
  it("replaces the body without changing frontmatter", () => {
    const content = "---\nstatus: doing\npriority: high\n---\n\nOld body\n";
    expect(replaceKanbanTaskBody(content, {
      description: "New body",
      checklist: [{ text: "Verify", completed: true }],
      attachments: [],
    })).toContain("---\nstatus: doing\npriority: high\n---\nNew body");
  });
});

describe("completion columns", () => {
  it("recognizes completion columns without treating every final column as done", () => {
    expect(isCompletionColumn("DONE", "Done")).toBe(true);
    expect(isCompletionColumn("archive", "Archive")).toBe(false);
  });
});


it("rejects negative and intermediate column labels", () => {
  for (const name of ["未完了", "未終了", "確認済み", "Not Done", "Not completed", "Incomplete", "To be finished"]) {
    expect(isCompletionColumn("todo", name)).toBe(false);
  }
  for (const name of ["完了", "✅ Done", "Finished", "終了", "済"]) {
    expect(isCompletionColumn("final", name)).toBe(true);
  }
});

it("lets the board select a single completion status or disable completion", () => {
  const columns = [{ value: "done", label: "Done" }, { value: "shipped", label: "発送済み" }];
  expect(isBoardCompletion(columns, "done")).toBe(true);
  expect(isBoardCompletion(columns, "done", "shipped")).toBe(false);
  expect(isBoardCompletion(columns, "shipped", "shipped")).toBe(true);
  expect(isBoardCompletion(columns, "done", "")).toBe(false);
});

it("rejects an intervening note edit before updating either properties or the body", () => {
  const task = { description: "new", checklist: [], attachments: [] };
  expect(() => editTaskNote("old", "other edit", task, () => {})).toThrow(/changed/i);
});

it("saves property and body changes together while keeping unrelated fields", () => {
  const note = "---\nstatus: todo\npriority: high\n---\n\nold";
  const task = { description: "edited", checklist: [], attachments: [] };
  expect(editTaskNote(note, note, task, fields => { fields.status = "done"; }))
    .toBe("---\nstatus: done\npriority: high\n---\nedited\n");
  const commented = "---\n# comment\nstatus: todo\n---\nold";
  expect(editTaskNote(commented, commented, task, () => {})).toContain("# comment");
  expect(editTaskNote(note, note, { ...task, description: "old" }, () => {})).toBe(note);
});

vi.mock("obsidian", async () => {
  const yaml = await import("yaml");
  return { parseYaml: yaml.parse, stringifyYaml: yaml.stringify };
});
