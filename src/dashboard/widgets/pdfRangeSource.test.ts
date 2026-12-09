import { afterEach, describe, expect, it, vi } from "vitest";
import { openPdfRangeSource, PDF_CHUNK_SIZE } from "./pdfRangeSource";

class Transport {
  constructor(readonly length: number, readonly initial: Uint8Array) {}
  requestDataRange(_begin: number, _end: number) {}
  onDataRange = vi.fn();
}

afterEach(() => vi.unstubAllGlobals());

describe("PDF local resource ranges", () => {
  const length = PDF_CHUNK_SIZE + 3;
  const firstChunk = () => new Response(new Uint8Array(PDF_CHUNK_SIZE), {
    status: 206, headers: { "Content-Range": `bytes 0-${PDF_CHUNK_SIZE - 1}/${length}` },
  });
  const url = "app://vault/books/test.pdf";

  it("reads only requested bytes, including an unaligned final chunk", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(firstChunk()).mockResolvedValueOnce(
      new Response(Uint8Array.of(3, 4, 5), {
        status: 206, headers: { "Content-Range": `bytes ${PDF_CHUNK_SIZE}-${length - 1}/${length}` },
      }),
    );
    vi.stubGlobal("fetch", fetch);
    const signal = new AbortController().signal;
    const transport = await openPdfRangeSource(url, Transport, signal, vi.fn());
    transport.requestDataRange(PDF_CHUNK_SIZE, length);
    await vi.waitFor(() => expect(transport.onDataRange).toHaveBeenCalledWith(PDF_CHUNK_SIZE, Uint8Array.of(3, 4, 5)));
    expect(fetch).toHaveBeenLastCalledWith(url, { headers: { Range: `bytes=${PDF_CHUNK_SIZE}-${length - 1}` }, signal });
  });

  it("retains a whole-file response as a Blob for subsequent reads", async () => {
    const bytes = new Uint8Array(length);
    bytes[length - 1] = 42;
    const fetch = vi.fn().mockResolvedValue(new Response(bytes));
    vi.stubGlobal("fetch", fetch);
    const transport = await openPdfRangeSource(url, Transport, new AbortController().signal, vi.fn());
    transport.requestDataRange(length - 1, length);
    await vi.waitFor(() => expect(transport.onDataRange).toHaveBeenCalledWith(length - 1, Uint8Array.of(42)));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("signals a read failure if the server returns bytes from a different offset", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(firstChunk()).mockResolvedValueOnce(firstChunk()));
    const onError = vi.fn();
    const transport = await openPdfRangeSource(url, Transport, new AbortController().signal, onError);
    transport.requestDataRange(PDF_CHUNK_SIZE, length);
    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(transport.onDataRange).not.toHaveBeenCalled();
  });
});
