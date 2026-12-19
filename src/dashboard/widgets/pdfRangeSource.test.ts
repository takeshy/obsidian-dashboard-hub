import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openPdfRangeSource, PDF_CHUNK_SIZE } from "./pdfRangeSource";

class Transport {
  constructor(readonly length: number, readonly initial: Uint8Array) {}
  requestDataRange(_begin: number, _end: number) {}
  onDataRange = vi.fn();
}

const requests: LocalRequest[] = [];
class LocalRequest {
  open = vi.fn();
  setRequestHeader = vi.fn();
  responseType = "";
  response?: Blob;
  status = 0;
  contentRange: string | null = null;
  onload!: () => void;
  onloadend!: () => void;
  onabort!: () => void;
  onerror!: () => void;
  getResponseHeader(name: string) {
    return name === "Content-Range" ? this.contentRange : null;
  }
  send() { requests.push(this); }
  abort = vi.fn(() => {
    this.onabort();
    this.onloadend();
  });
  respond(bytes: Uint8Array<ArrayBuffer>, contentRange: string | null = null) {
    this.status = contentRange ? 206 : 200;
    this.contentRange = contentRange;
    this.response = new Blob([bytes]);
    this.onload();
    this.onloadend();
  }
}

beforeEach(() => {
  requests.length = 0;
  vi.stubGlobal("XMLHttpRequest", LocalRequest);
});
afterEach(() => vi.unstubAllGlobals());

describe("PDF local resource ranges", () => {
  const length = PDF_CHUNK_SIZE + 3;
  const url = "app://vault/books/test.pdf";
  const firstChunk = (request: LocalRequest) =>
    request.respond(new Uint8Array(PDF_CHUNK_SIZE), `bytes 0-${PDF_CHUNK_SIZE - 1}/${length}`);

  it("reads only requested bytes, including an unaligned final chunk", async () => {
    const pending = openPdfRangeSource(url, Transport, new AbortController().signal, vi.fn());
    expect(requests[0].open).toHaveBeenCalledWith("GET", url);
    expect(requests[0].responseType).toBe("blob");
    expect(requests[0].setRequestHeader).toHaveBeenCalledWith("Range", `bytes=0-${PDF_CHUNK_SIZE - 1}`);
    firstChunk(requests[0]);
    const transport = await pending;
    transport.requestDataRange(PDF_CHUNK_SIZE, length);
    expect(requests[1].setRequestHeader).toHaveBeenCalledWith("Range", `bytes=${PDF_CHUNK_SIZE}-${length - 1}`);
    requests[1].respond(Uint8Array.of(3, 4, 5), `bytes ${PDF_CHUNK_SIZE}-${length - 1}/${length}`);
    await vi.waitFor(() => expect(transport.onDataRange).toHaveBeenCalledWith(PDF_CHUNK_SIZE, Uint8Array.of(3, 4, 5)));
  });

  it("retains a whole-file response as a Blob for subsequent reads", async () => {
    const bytes = new Uint8Array(length);
    bytes[length - 1] = 42;
    const pending = openPdfRangeSource(url, Transport, new AbortController().signal, vi.fn());
    requests[0].respond(bytes);
    const transport = await pending;
    transport.requestDataRange(length - 1, length);
    await vi.waitFor(() => expect(transport.onDataRange).toHaveBeenCalledWith(length - 1, Uint8Array.of(42)));
    expect(requests).toHaveLength(1);
  });

  it("signals a read failure if the server returns bytes from a different offset", async () => {
    const onError = vi.fn();
    const pending = openPdfRangeSource(url, Transport, new AbortController().signal, onError);
    firstChunk(requests[0]);
    const transport = await pending;
    transport.requestDataRange(PDF_CHUNK_SIZE, length);
    firstChunk(requests[1]);
    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(transport.onDataRange).not.toHaveBeenCalled();
  });

  it("rejects an unavailable local resource so the viewer can retry through the vault", async () => {
    const pending = openPdfRangeSource(url, Transport, new AbortController().signal, vi.fn());
    requests[0].onerror();
    requests[0].onloadend();
    await expect(pending).rejects.toThrow("Could not read PDF byte range");
  });

  it("never starts a read after disposal", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(openPdfRangeSource(url, Transport, controller.signal, vi.fn())).rejects.toMatchObject({ name: "AbortError" });
    expect(requests).toHaveLength(0);
  });

  it("cancels only pending reads and skips the vault fallback on disposal", async () => {
    const controller = new AbortController();
    const onError = vi.fn();
    const pending = openPdfRangeSource(url, Transport, controller.signal, onError);
    firstChunk(requests[0]);
    const transport = await pending;
    transport.requestDataRange(PDF_CHUNK_SIZE, length);
    controller.abort();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(requests[0].abort).not.toHaveBeenCalled();
    expect(requests[1].abort).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
    expect(transport.onDataRange).not.toHaveBeenCalled();
  });
});
