import { describe, expect, it } from "vitest";
import { PdfTextLayout, type PdfTextContent } from "./pdfTextLayout";

const styles = { f: { fontFamily: "sans-serif", vertical: false } };
const item = {
  str: "選択iiii範囲", dir: "ltr", transform: [10, 0, 0, 10, 30, 50],
  width: 50, height: 10, fontName: "f", hasEOL: true,
  chars: Array.from("選択iiii範囲", (c, i) => ({
    c, r: [[30, 40, 50, 52.5, 55, 57.5, 60, 70][i], 0, 0, 0],
  })),
};

describe("PDF selection", () => {
  it("aligns mixed-width runs across streamed chunks and keeps one line ending", () => {
    const layout = new PdfTextLayout(() => 10);
    layout.align({ items: [], styles });
    const { items } = layout.align({ items: [item], styles: {} });
    expect(items.map(part => "str" in part && [part.str, part.transform[4], part.width, part.hasEOL])).toEqual([
      ["選択", 30, 20, false], ["iiii", 50, 10, false], ["範囲", 60, 20, true],
    ]);
    expect(item.transform[4]).toBe(30);
  });

  it("keeps marked content, a separate space and its duplicate box in sync", () => {
    const run = { ...item, chars: [{ c: " ", r: [27, 0, 30, 10] }, ...item.chars] };
    const input: PdfTextContent = {
      styles,
      items: [{ type: "beginMarkedContent" }, { ...item, str: " ", width: 3 }, run, { type: "endMarkedContent" }],
    };
    const { items } = new PdfTextLayout(() => 10).align(input);
    expect(items.map(part => "str" in part ? part.str : part.type)).toEqual([
      "beginMarkedContent", " ", "選択", "iiii", "範囲", "endMarkedContent",
    ]);
  });

  it("leaves matching fonts, missing or inconsistent boxes and rotated text alone", () => {
    const input = [
      { ...item, chars: undefined }, { ...item, chars: item.chars.slice(1) },
      { ...item, str: "選択WWWW範囲" }, { ...item, dir: "ttb" },
      { ...item, transform: [0, 10, -10, 0, 30, 50] },
    ];
    expect(new PdfTextLayout(() => 10).align({ styles, items: input }).items).toEqual(input);
    const matching = new PdfTextLayout((_, c) => c === "i" ? 2.5 : 10);
    expect(matching.align({ styles, items: [item] }).items[0]).toBe(item);
  });

  it("fits measured widths without replacing PDF.js transforms or counting empty line breaks", () => {
    const layout = new PdfTextLayout(() => 10);
    layout.align({ styles, items: [{ ...item, str: "" }, { ...item, dir: "ttb" }, item] });
    const spans = [10, 20, 16, 50].map(width => ({
      style: { transform: "scaleX(0.8)", scale: "" }, getBoundingClientRect: () => ({ width }),
    }));
    const layer = {
      getBoundingClientRect: () => ({ width: 400 }),
      querySelectorAll: () => spans,
    } as unknown as HTMLElement;
    layout.fit(layer, 200, false);
    expect(spans.map(s => s.style.scale)).toEqual(["", "2 1", "1.25 1", "0.8 1"]);
    expect(spans.every(s => s.style.transform === "scaleX(0.8)")).toBe(true);
  });
});
