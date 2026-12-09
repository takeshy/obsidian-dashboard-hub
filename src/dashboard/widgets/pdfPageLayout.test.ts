import { describe, expect, it } from "vitest";
import { PdfPageLayout } from "./pdfPageLayout";

describe("PDF page layout", () => {
  it("locates distant pages including gaps and the document boundaries", () => {
    const layout = new PdfPageLayout(2048, 1.5, 400);
    const top = 1900 * 612;
    expect(layout.pageAt(-12)).toBe(1);
    expect(layout.pageAt(top - 1)).toBe(1900);
    expect(layout.pageAt(top)).toBe(1901);
    expect(layout.pageAt(layout.top(2049))).toBe(2048);
  });

  it("keeps measured page proportions when resizing a mixed-size document", () => {
    const layout = new PdfPageLayout(2048, 1.5, 400);
    const previousTop = layout.top(1901);
    expect(layout.measure(300, 0.75)).toBe(true);
    expect(layout.top(1901)).toBe(previousTop - 300);
    expect(layout.measure(300, 0.75)).toBe(false);
    layout.width = 800;
    expect(layout.height(300)).toBe(600);
    expect(layout.height(301)).toBe(1200);
    expect(layout.pageAt(layout.top(1901) + 600)).toBe(1901);
  });
});
