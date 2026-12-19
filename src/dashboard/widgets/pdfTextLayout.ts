// Obsidian's PDF.js exposes character boxes in page coordinates when
// includeChars is set. Standard PDF.js builds can omit these extra fields.
interface PdfTextItem {
  str: string;
  dir: string;
  transform: number[];
  width: number;
  height: number;
  fontName: string;
  hasEOL: boolean;
  chars?: { c: string; r: number[] }[];
}

export interface PdfTextContent {
  items: (PdfTextItem | { type: string })[];
  styles: Record<string, { fontFamily: string; vertical: boolean }>;
}

type Measure = (family: string, char: string) => number;

// Keep runs together while the browser's substitute font can be stretched
// to the PDF width without moving an interior caret by more than 0.06 em.
function splitRun(item: PdfTextItem, family: string, measure: Measure): PdfTextItem[] {
  const { str, chars, transform, width } = item;
  if (!chars || str.length < 2 || chars.length < str.length ||
      !/^[\p{Script=Latin}\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Common}]+$/u.test(str)) {
    return [item];
  }
  // A standalone space can also be included in the next item's boxes.
  const first = chars.length - str.length;
  const origin = transform[4];
  const tolerance = item.height * 0.06;
  if (!chars[first]?.r || Math.abs(chars[first].r[0] - origin) > tolerance) return [item];
  const parts: PdfTextItem[] = [];
  let start = 0, offset = 0, browser = 0;
  let min = 0, max = Infinity;
  function append(end: number, right: number) {
    const matrix = transform.slice();
    matrix[4] = origin + offset;
    parts.push({
      ...item, str: str.slice(start, end), transform: matrix, width: right - offset,
      chars: chars?.slice(first + start, first + end), hasEOL: item.hasEOL && end === str.length,
    });
  }
  for (let i = 0; i < str.length; i++) {
    if (chars[first + i]?.c !== str[i]) return [item];
    const left = i ? chars[first + i].r[0] - origin : 0;
    const right = i + 1 < str.length ? chars[first + i + 1]?.r?.[0] - origin : width;
    const measured = measure(family, str[i]);
    if (!(right > left && right <= width && measured > 0)) return [item];
    const ratio = (right - offset) / (browser + measured);
    if (ratio < min || ratio > max) {
      append(i, left);
      start = i;
      offset = left;
      browser = min = 0;
      max = Infinity;
    }
    browser += measured;
    min = Math.max(min, (right - offset - tolerance) / browser);
    max = Math.min(max, (right - offset + tolerance) / browser);
  }
  if (!start) return [item];
  append(str.length, width);
  return parts;
}

// Styles may arrive in an earlier chunk. Keep only metrics and the target
// widths of visible text spans while PDF.js streams the page.
export class PdfTextLayout {
  private readonly families = new Map<string, string>();
  private readonly widths: number[] = [];

  constructor(private readonly measure: Measure) {}

  align(chunk: PdfTextContent): PdfTextContent {
    for (const [name, style] of Object.entries(chunk.styles)) {
      if (!style.vertical) this.families.set(name, style.fontFamily);
    }
    const items: PdfTextContent["items"] = [];
    for (const item of chunk.items) {
      if (!("str" in item) || !item.str) {
        items.push(item);
        continue;
      }
      const [a, b, c, d] = item.transform;
      const family = this.families.get(item.fontName);
      if (!family || item.dir !== "ltr" || a <= 0 || b || c || d <= 0 || item.width <= 0) {
        items.push(item);
        this.widths.push(0);
        continue;
      }
      for (const part of splitRun(item, family, this.measure)) {
        items.push(part);
        this.widths.push(part.width);
      }
    }
    return { ...chunk, items };
  }

  fit(layer: HTMLElement, pageWidth: number, sideways: boolean) {
    // Measure after PDF.js applies its transforms. An independent CSS scale
    // preserves both its inline transforms and its minimum font size handling.
    const axis = sideways ? "height" : "width";
    const scale = layer.getBoundingClientRect()[axis] / pageWidth;
    if (!(scale > 0)) return;
    const spans = layer.querySelectorAll<HTMLElement>('span[role="presentation"]');
    const adjustments: [HTMLElement, number][] = [];
    spans.forEach((span, i) => {
      if (!this.widths[i]) return;
      const width = span.getBoundingClientRect()[axis];
      if (width > 0) adjustments.push([span, this.widths[i] * scale / width]);
    });
    for (const [span, ratio] of adjustments) span.style.scale = `${ratio} 1`;
  }
}

export function createTextMeasure(doc: Document): Measure {
  const ctx = doc.createDocumentFragment().createEl("canvas").getContext("2d");
  const cache = new Map<string, number>();
  return (family, char) => {
    if (!ctx) return 0;
    const key = family + char;
    if (!cache.has(key)) {
      ctx.font = `100px ${family}`;
      cache.set(key, ctx.measureText(char).width);
    }
    return cache.get(key)!;
  };
}
