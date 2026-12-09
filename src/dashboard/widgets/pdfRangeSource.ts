// PDF.js only enables its own range reader for HTTP(S). Obsidian also serves
// vault files through local app URLs, where the browser can request byte ranges.
export const PDF_CHUNK_SIZE = 256 * 1024;

interface RangeTransport {
  requestDataRange: (begin: number, end: number) => void;
  onDataRange: (begin: number, chunk: Uint8Array) => void;
}

export type PdfRangeTransportConstructor = new (length: number, initialData: Uint8Array) => RangeTransport;

export async function openPdfRangeSource(
  url: string,
  Transport: PdfRangeTransportConstructor,
  signal: AbortSignal,
  onError: (error: unknown) => void,
) {
  const request = (begin: number, end: number) => fetch(url, {
    headers: { Range: `bytes=${begin}-${end - 1}` },
    signal,
  });
  const first = await request(0, PDF_CHUNK_SIZE);
  let length: number;
  let initial: Uint8Array;
  let read: (begin: number, end: number) => Promise<ArrayBuffer>;

  if (first.status === 200) {
    // Keep the browser-backed Blob when an adapter only serves whole files.
    const blob = await first.blob();
    length = blob.size;
    initial = new Uint8Array(await blob.slice(0, PDF_CHUNK_SIZE).arrayBuffer());
    read = (begin, end) => blob.slice(begin, end).arrayBuffer();
  } else {
    const range = first.headers.get("Content-Range")?.match(/^bytes 0-(\d+)\/(\d+)$/i);
    if (first.status !== 206 || !range) throw new Error("PDF byte range unavailable");
    length = Number(range[2]);
    initial = new Uint8Array(await first.arrayBuffer());
    if (initial.length !== Math.min(PDF_CHUNK_SIZE, length) || initial.length !== Number(range[1]) + 1) {
      throw new Error("Incomplete initial PDF byte range");
    }
    read = async (begin, end) => {
      const response = await request(begin, end);
      if (response.status !== 206 || response.headers.get("Content-Range") !== `bytes ${begin}-${end - 1}/${length}`) {
        throw new Error("Unexpected PDF byte range");
      }
      const buffer = await response.arrayBuffer();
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
