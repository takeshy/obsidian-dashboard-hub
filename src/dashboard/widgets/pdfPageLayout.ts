// Unseen pages use the first page's aspect ratio. Prefix sums let the viewer
// locate a page at any scroll position without measuring or mounting its DOM.
const PAGE_GAP = 12;

export class PdfPageLayout {
  private readonly cumulativeHeights: Float64Array;

  constructor(readonly count: number, firstRatio: number, public width: number) {
    this.cumulativeHeights = new Float64Array(count + 1);
    for (let i = 1; i <= count; i++) this.cumulativeHeights[i] = i * firstRatio;
  }

  top(page: number): number {
    return this.cumulativeHeights[page - 1] * this.width + (page - 1) * PAGE_GAP;
  }

  height(page: number): number {
    return this.top(page + 1) - this.top(page) - PAGE_GAP;
  }

  measure(page: number, ratio: number): boolean {
    const delta = ratio - (this.cumulativeHeights[page] - this.cumulativeHeights[page - 1]);
    if (Math.abs(delta) < 0.000001) return false;
    for (let i = page; i <= this.count; i++) this.cumulativeHeights[i] += delta;
    return true;
  }

  pageAt(y: number): number {
    let low = 1;
    let high = this.count;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (this.top(mid) <= y) low = mid;
      else high = mid - 1;
    }
    return low;
  }
}
