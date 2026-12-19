// PDF.js only enables its own range reader for HTTP(S). Obsidian also serves
// vault files through local app URLs, where the browser can request byte ranges.
export const PDF_CHUNK_SIZE = 256 * 1024;

interface RangeTransport {
  requestDataRange: (begin: number, end: number) => void;
  onDataRange: (begin: number, chunk: Uint8Array) => void;
}

export type PdfRangeTransportConstructor = new (length: number, initialData: Uint8Array) => RangeTransport;

// Only non-HTTP vault resources reach this reader. They need the webview's
// local protocol handler, abort support and a Blob if Range is ignored.
function readLocalRange(url: string, begin: number, end: number, signal: AbortSignal) {
  return new Promise<{ status: number; contentRange: string | null; blob: Blob }>((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    xhr.open("GET", url);
    xhr.responseType = "blob";
    xhr.setRequestHeader("Range", `bytes=${begin}-${end - 1}`);
    const abort = () => xhr.abort();
    xhr.onload = () => {
      if (!(xhr.response instanceof Blob)) {
        reject(new Error("Missing PDF data"));
        return;
      }
      resolve({ status: xhr.status, contentRange: xhr.getResponseHeader("Content-Range"), blob: xhr.response });
    };
    xhr.onerror = () => reject(new Error("Could not read PDF byte range"));
    xhr.onabort = () => reject(new DOMException("PDF read aborted", "AbortError"));
    xhr.onloadend = () => signal.removeEventListener("abort", abort);
    xhr.send();
    signal.addEventListener("abort", abort, { once: true });
  });
}

export async function openPdfRangeSource(
  url: string,
  Transport: PdfRangeTransportConstructor,
  signal: AbortSignal,
  onError: (error: unknown) => void,
) {
  const request = (begin: number, end: number) => readLocalRange(url, begin, end, signal);
  const first = await request(0, PDF_CHUNK_SIZE);
  let length: number;
  let initial: Uint8Array;
  let read: (begin: number, end: number) => Promise<ArrayBuffer>;

  if (first.status === 200) {
    // Keep the browser-backed Blob when an adapter only serves whole files.
    const { blob } = first;
    length = blob.size;
    initial = new Uint8Array(await blob.slice(0, PDF_CHUNK_SIZE).arrayBuffer());
    read = (begin, end) => blob.slice(begin, end).arrayBuffer();
  } else {
    const range = first.contentRange?.match(/^bytes 0-(\d+)\/(\d+)$/i);
    if (first.status !== 206 || !range) throw new Error("PDF byte range unavailable");
    length = Number(range[2]);
    initial = new Uint8Array(await first.blob.arrayBuffer());
    if (initial.length !== Math.min(PDF_CHUNK_SIZE, length) || initial.length !== Number(range[1]) + 1) {
      throw new Error("Incomplete initial PDF byte range");
    }
    read = async (begin, end) => {
      const response = await request(begin, end);
      if (response.status !== 206 || response.contentRange !== `bytes ${begin}-${end - 1}/${length}`) {
        throw new Error("Unexpected PDF byte range");
      }
      const buffer = await response.blob.arrayBuffer();
      if (buffer.byteLength !== end - begin) throw new Error("Incomplete PDF byte range");
      return buffer;
    };
  }

  const transport = new Transport(length, initial);
  transport.requestDataRange = (begin, end) => {
    void read(begin, end).then(buffer => {
      if (!signal.aborted) transport.onDataRange(begin, new Uint8Array(buffer));
    }).catch(error => {
      if (!signal.aborted) onError(error);
    });
  };
  return transport;
}
