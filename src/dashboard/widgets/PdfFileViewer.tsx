import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { loadPdfJs, TFile } from "obsidian";
import { openPdfRangeSource, PDF_CHUNK_SIZE, type PdfRangeTransportConstructor } from "./pdfRangeSource";
import { PdfPageLayout } from "./pdfPageLayout";
import { createTextMeasure, PdfTextLayout, type PdfTextContent } from "./pdfTextLayout";
import type { WidgetContext } from "../types";

export interface PdfQuoteAnchor {
  anchor: string;
  quotePrefix?: string;
  quoteSuffix?: string;
}

export interface PdfSelectionRoot {
  root: Node;
  win: Window;
}

export interface PdfFileViewerHandle {
  prepareQuote: (quote: string, page?: number) => Promise<boolean>;
  getPosition: () => PdfPosition | undefined;
  scrollTopFor: (position: PdfPosition) => number | undefined;
  getScrollContainer: () => HTMLElement | null;
  getSelectionRoots: () => PdfSelectionRoot[];
}

interface PdfPosition {
  page: number;
  offset: number;
}

interface PdfPageSlot {
  page: PdfPageProxy | null;
  wrapper: HTMLDivElement;
  canvas: HTMLCanvasElement;
  textLayer: HTMLDivElement;
  started: boolean;
  ready: Promise<void>;
  finish: () => void;
  renderTask?: PdfRenderTask;
  textTask?: { cancel?: () => void };
}

interface PdfViewport {
  width: number;
  height: number;
  scale: number;
  userUnit?: number;
  rotation?: number;
}

interface PdfRenderTask {
  cancel: () => void;
  promise: Promise<void>;
}

interface PdfPageProxy {
  cleanup: () => void;
  getViewport: (options: { scale: number }) => PdfViewport;
  streamTextContent: (options: { includeMarkedContent: boolean; includeChars: boolean }) => ReadableStream<PdfTextContent>;
  getTextContent: (options: { includeMarkedContent: boolean; includeChars?: boolean }) => Promise<PdfTextContent>;
  render: (options: {
    canvas: HTMLCanvasElement;
    canvasContext: CanvasRenderingContext2D;
    viewport: PdfViewport;
    transform?: number[];
  }) => PdfRenderTask;
}

interface PdfDocumentProxy {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfPageProxy>;
}

interface PdfLoadingTask {
  promise: Promise<PdfDocumentProxy>;
  destroy: () => Promise<void>;
}

interface PdfTextLayerTask {
  render: () => Promise<void>;
  cancel?: () => void;
}

interface PdfLegacyTextLayerTask {
  promise?: Promise<void>;
  cancel?: () => void;
}

interface PdfJsApi {
  PDFDataRangeTransport?: PdfRangeTransportConstructor;
  getDocument: (options: {
    url?: string;
    range?: InstanceType<PdfRangeTransportConstructor>;
    data?: Uint8Array;
    disableAutoFetch?: boolean;
    disableStream?: boolean;
    rangeChunkSize?: number;
    cMapUrl: string;
    cMapPacked: boolean;
    standardFontDataUrl: string;
  }) => PdfLoadingTask;
  TextLayer?: new (options: {
    textContentSource: unknown;
    container: HTMLDivElement;
    viewport: PdfViewport;
  }) => PdfTextLayerTask;
  renderTextLayer?: (options: {
    textContentSource: unknown;
    container: HTMLDivElement;
    viewport: PdfViewport;
  }) => PdfLegacyTextLayerTask;
}

async function loadTypedPdfJs(): Promise<PdfJsApi> {
  const loaded: unknown = await loadPdfJs();
  if (!loaded || typeof loaded !== "object") throw new Error("PDF.js did not load");
  return loaded as PdfJsApi;
}

function selectionFrom(root: Node, win: Window): { text: string; anchor?: PdfQuoteAnchor } {
  const selection = win.getSelection();
  const text = selection?.toString().trim() ?? "";
  if (!text || !selection?.rangeCount) return { text: "" };
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return { text: "" };

  const element = range.startContainer.nodeType === Node.ELEMENT_NODE
    ? range.startContainer as Element
    : range.startContainer.parentElement;
  const pageEl = element?.closest<HTMLElement>("[data-pdf-page]");
  const page = Number(pageEl?.dataset.pdfPage) || 0;
  const contextRoot = pageEl ?? root;
  const doc = range.startContainer.ownerDocument;
  if (!doc) return { text: "" };
  const beforeRange = doc.createRange();
  beforeRange.setStart(contextRoot, 0);
  beforeRange.setEnd(range.startContainer, range.startOffset);
  const afterRange = doc.createRange();
  afterRange.setStart(range.endContainer, range.endOffset);
  afterRange.setEnd(contextRoot, contextRoot.childNodes.length);
  const prefix = beforeRange.toString().replace(/\s+/g, " ").trim().slice(-30);
  const suffix = afterRange.toString().replace(/\s+/g, " ").trim().slice(0, 30);
  return {
    text,
    anchor: {
      anchor: page ? `page=${page}` : "text",
      ...(prefix ? { quotePrefix: prefix } : {}),
      ...(suffix ? { quoteSuffix: suffix } : {}),
    },
  };
}

async function renderTextLayer(
  pdfjs: PdfJsApi,
  slot: PdfPageSlot,
  page: PdfPageProxy,
  viewport: PdfViewport,
) {
  slot.textTask?.cancel?.();
  const layer = slot.textLayer;
  layer.replaceChildren();
  const scale = viewport.scale * (viewport.userUnit ?? 1);
  layer.style.setProperty("--scale-factor", String(viewport.scale));
  layer.style.setProperty("--total-scale-factor", String(scale));
  const sideways = (viewport.rotation ?? 0) % 180 !== 0;
  const width = sideways ? viewport.height : viewport.width;
  const layout = new PdfTextLayout(createTextMeasure(layer.ownerDocument));
  const options = { includeMarkedContent: true, includeChars: true };
  if (pdfjs.TextLayer) {
    const source = page.streamTextContent(options).pipeThrough(new TransformStream({
      transform(chunk, controller) { controller.enqueue(layout.align(chunk)); },
    }));
    const task = new pdfjs.TextLayer({ textContentSource: source, container: layer, viewport });
    slot.textTask = task;
    await task.render();
  } else {
    if (!pdfjs.renderTextLayer) throw new Error("PDF.js text-layer API is unavailable");
    const content = await page.getTextContent(options);
    if (!layer.isConnected) return;
    const task = pdfjs.renderTextLayer({ textContentSource: layout.align(content), container: layer, viewport });
    slot.textTask = task;
    if (task.promise) await task.promise;
  }
  if (!layer.isConnected) return;
  layer.style.width = `${width}px`;
  layer.style.height = `${sideways ? viewport.width : viewport.height}px`;
  layout.fit(layer, width / scale, sideways);
}
// The pages container has 12px padding. FileWidget saves a point 8px below its top.
const PDF_PADDING = 12;

function readingPosition(layout: PdfPageLayout, scrollTop: number): PdfPosition {
  const y = scrollTop + 8 - PDF_PADDING;
  const page = layout.pageAt(y);
  return { page, offset: Math.max(0, Math.min(1, (y - layout.top(page)) / (layout.height(page) || 1))) };
}

function scrollTopFor(layout: PdfPageLayout, position: PdfPosition): number {
  return Math.max(0, layout.top(position.page) + layout.height(position.page) * position.offset + PDF_PADDING - 8);
}

const PdfFileViewer = forwardRef<PdfFileViewerHandle, {
  ctx: WidgetContext;
  file: TFile;
  onSelectionContextMenu: (text: string, x: number, y: number, anchor?: PdfQuoteAnchor) => void;
  onRenderTick?: () => void;
  onReady?: () => void;
}>(function PdfFileViewer({ ctx, file, onSelectionContextMenu, onRenderTick, onReady }, ref) {
  const hostRef = useRef<HTMLDivElement>(null);
  const layoutRef = useRef<PdfPageLayout | null>(null);
  const prepareQuoteRef = useRef<PdfFileViewerHandle["prepareQuote"] | null>(null);
  const [error, setError] = useState("");
  const [binaryFallbackFile, setBinaryFallbackFile] = useState<TFile | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    const controller = new AbortController();
    let frame = 0;
    let loadingTask: PdfLoadingTask | undefined;
    let resizeObserver: ResizeObserver | undefined;
    const slots = new Map<number, PdfPageSlot>();
    const track = host.createDiv({ cls: "dashboard-hub-db-pdf-track" });
    setError("");

    function release(number: number, slot: PdfPageSlot) {
      slots.delete(number);
      slot.renderTask?.cancel();
      slot.textTask?.cancel?.();
      slot.finish();
      slot.wrapper.remove();
      slot.canvas.width = slot.canvas.height = 0;
      slot.page?.cleanup();
    }

    let updateWindow: (() => void) | undefined;
    const scheduleUpdate = () => {
      if (frame || disposed) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        updateWindow?.();
      });
    };

    void (async () => {
      try {
        const pdfjs = await loadTypedPdfJs();
        if (disposed) return;
        const resources = {
          cMapUrl: "/lib/pdfjs/cmaps/",
          cMapPacked: true,
          standardFontDataUrl: "/lib/pdfjs/standard_fonts/",
        };
        let pdf: PdfDocumentProxy;
        if (binaryFallbackFile === file) {
          const data = await ctx.app.vault.readBinary(file);
          if (disposed) return;
          loadingTask = pdfjs.getDocument({ ...resources, data: new Uint8Array(data) });
          pdf = await loadingTask.promise;
        } else {
          // A vault adapter can reject resource URLs or fail a later range read.
          // Restart from the vault API in either case, including after the first render.
          const retryFromVault = () => {
            if (!disposed) setBinaryFallbackFile(file);
          };
          try {
            const url = ctx.app.vault.getResourcePath(file);
            let range;
            if (file.stat.size > 2 * PDF_CHUNK_SIZE && !/^https?:/i.test(url) && pdfjs.PDFDataRangeTransport) {
              range = await openPdfRangeSource(url, pdfjs.PDFDataRangeTransport, controller.signal, retryFromVault);
              if (disposed) return;
            }
            loadingTask = pdfjs.getDocument({
              ...resources,
              ...(range ? { range } : { url }),
              disableAutoFetch: true,
              disableStream: true,
              rangeChunkSize: PDF_CHUNK_SIZE,
            });
            pdf = await loadingTask.promise;
          } catch {
            retryFromVault();
            return;
          }
        }
        if (disposed) return;
        const firstPage = await pdf.getPage(1);
        if (disposed) return;
        const firstSize = firstPage.getViewport({ scale: 1 });
        const layout = new PdfPageLayout(pdf.numPages, firstSize.height / firstSize.width, track.clientWidth);


        function positionPages() {
          track.style.height = `${layout.top(layout.count + 1)}px`;
          for (const [number, slot] of slots) {
            slot.wrapper.style.top = `${layout.top(number)}px`;
            slot.wrapper.style.height = `${layout.height(number)}px`;
          }
        }

        const draw = async (number: number, slot: PdfPageSlot) => {
          const page = await pdf.getPage(number);
          if (slots.get(number) !== slot) return;
          slot.page = page;
          const size = page.getViewport({ scale: 1 });
          const position = readingPosition(layout, host.scrollTop);
          if (layout.measure(number, size.height / size.width)) {
            positionPages();
            host.scrollTop = scrollTopFor(layout, position);
            scheduleUpdate();
          }
          const viewport = page.getViewport({ scale: layout.width / size.width });
          // Bound the bitmap even on high-DPI displays and unusually tall pages.
          const dpr = Math.min(window.devicePixelRatio || 1, 3,
            Math.sqrt(4_194_304 / (viewport.width * viewport.height)),
            8192 / Math.max(viewport.width, viewport.height));
          slot.canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
          slot.canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
          const context = slot.canvas.getContext("2d");
          if (!context) return;
          slot.renderTask = page.render({
            canvas: slot.canvas,
            canvasContext: context,
            viewport,
            transform: [slot.canvas.width / viewport.width, 0, 0, slot.canvas.height / viewport.height, 0, 0],
          });
          await slot.renderTask.promise;
          if (slots.get(number) !== slot) return;
          await renderTextLayer(pdfjs, slot, page, viewport);
          if (slots.get(number) === slot) onRenderTick?.();
        };

        // Render one page at a time and reprioritize after every scroll.
        let drawing = false;
        const drain = async () => {
          if (drawing) return;
          drawing = true;
          while (!disposed) {
            const current = layout.pageAt(host.scrollTop - PDF_PADDING);
            const next = Array.from(slots).filter(([, slot]) => !slot.started)
              .sort(([a], [b]) => Math.abs(a - current) - Math.abs(b - current))[0];
            if (!next) break;
            const [number, slot] = next;
            slot.started = true;
            try {
              await draw(number, slot);
            } catch (error) {
              if (slots.get(number) === slot) console.warn("Could not render PDF page.", error);
            } finally {
              slot.finish();
            }
          }
          drawing = false;
        };

        updateWindow = () => {
          const width = track.clientWidth;
          if (!width || !host.clientHeight) return;
          if (width !== layout.width) {
            const position = readingPosition(layout, host.scrollTop);
            slots.forEach((slot, number) => release(number, slot));
            layout.width = width;
            positionPages();
            host.scrollTop = scrollTopFor(layout, position);
          }
          const y = host.scrollTop - PDF_PADDING;
          const first = Math.max(1, layout.pageAt(y) - 1);
          const last = Math.min(layout.count, layout.pageAt(y + host.clientHeight) + 1);
          for (const [number, slot] of slots) {
            if (number < first || number > last) release(number, slot);
          }
          for (let number = first; number <= last; number++) {
            if (slots.has(number)) continue;
            const wrapper = track.createDiv({
              cls: "dashboard-hub-db-pdf-page",
              attr: { "data-pdf-page": String(number) },
            });
            // Preserve document order for selections spanning adjacent pages.
            for (const sibling of Array.from(track.children)) {
              if (Number((sibling as HTMLElement).dataset.pdfPage) > number) {
                track.insertBefore(wrapper, sibling);
                break;
              }
            }
            wrapper.style.top = `${layout.top(number)}px`;
            wrapper.style.height = `${layout.height(number)}px`;
            let finish!: () => void;
            const ready = new Promise<void>(resolve => { finish = resolve; });
            slots.set(number, {
              wrapper,
              canvas: wrapper.createEl("canvas"),
              textLayer: wrapper.createDiv({ cls: "dashboard-hub-db-pdf-text-layer" }),
              started: false,
              ready,
              finish,
              page: null,
            });
          }
          void drain();
          if (!layoutRef.current) {
            layoutRef.current = layout;
            onReady?.();
          }
        };

        let navigation = 0;
        prepareQuoteRef.current = async (quote, number) => {
          const request = ++navigation;
          try {
            if (number === undefined) {
              // Older memos may have no page anchor. Search text one page at a time.
              const needle = quote.replace(/\s/g, "");
              for (let i = 1; i <= pdf.numPages; i++) {
                if (disposed || request !== navigation) return false;
                const page = await pdf.getPage(i);
                if (disposed || request !== navigation) return false;
                const content = await page.getTextContent({ includeMarkedContent: false });
                if (!slots.has(i)) page.cleanup();
                if (content.items.map(item => "str" in item ? item.str : "").join("").replace(/\s/g, "").includes(needle)) {
                  number = i;
                  break;
                }
              }
            }
            if (disposed || request !== navigation || !number || number > pdf.numPages) return false;
            host.scrollTop = PDF_PADDING + layout.top(number);
            updateWindow?.();
            await slots.get(number)?.ready;
            return !disposed && request === navigation && slots.has(number);
          } catch (error) {
            if (!disposed) console.warn("Could not navigate to PDF quote.", error);
            return false;
          }
        };

        positionPages();
        updateWindow();
        host.addEventListener("scroll", scheduleUpdate, { passive: true });
        resizeObserver = new ResizeObserver(scheduleUpdate);
        resizeObserver.observe(host);
      } catch (error) {
        if (!disposed) {
          console.error("Could not load PDF.", error);
          setError("Could not display PDF");
        }
      }
    })();

    return () => {
      disposed = true;
      controller.abort();
      layoutRef.current = null;
      prepareQuoteRef.current = null;
      host.removeEventListener("scroll", scheduleUpdate);
      window.cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      slots.forEach((slot, number) => release(number, slot));
      if (loadingTask) void loadingTask.destroy();
      track.remove();
    };
  }, [binaryFallbackFile, ctx.app, file, onRenderTick, onReady]);

  useImperativeHandle(ref, () => ({
    prepareQuote: (quote, page) => prepareQuoteRef.current?.(quote, page) ?? Promise.resolve(false),
    getPosition: () => layoutRef.current && hostRef.current
      ? readingPosition(layoutRef.current, hostRef.current.scrollTop) : undefined,
    scrollTopFor: (position) => layoutRef.current && position.page <= layoutRef.current.count
      ? scrollTopFor(layoutRef.current, position) : undefined,
    getScrollContainer: () => hostRef.current,
    getSelectionRoots: () => hostRef.current
      ? [{ root: hostRef.current, win: hostRef.current.ownerDocument.defaultView ?? window }]
      : [],
  }), []);

  const handleContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    const host = hostRef.current;
    if (!host) return;
    const selected = selectionFrom(host, host.ownerDocument.defaultView ?? window);
    if (!selected.text) return;
    event.preventDefault();
    event.stopPropagation();
    onSelectionContextMenu(selected.text, event.clientX, event.clientY, selected.anchor);
  };

  return (
    <div className="dashboard-hub-db-pdf-shell">
      <div ref={hostRef} className="dashboard-hub-db-pdf-pages" onContextMenu={handleContextMenu} />
      {error && <div className="dashboard-hub-db-pdf-error">{error}</div>}
    </div>
  );
});

PdfFileViewer.displayName = "PdfFileViewer";

export default PdfFileViewer;
