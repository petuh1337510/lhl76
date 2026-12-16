import { Resolver } from "node:dns/promises";
import { request as httpsRequest } from "node:https";

import { trace, SpanStatusCode } from "@opentelemetry/api";
import { publicIpv4 } from "@/lib/remote-image-policy";

export class UnsafePhotoAddress extends Error {}
let active = 0;
const queue: Array<() => void> = [];
async function slot() {
  if (active < 4) {
    active++;
    return;
  }
  if (queue.length >= 24) throw new Error("Busy");
  await new Promise<void>((resolve, reject) => {
    const resume = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      const index = queue.indexOf(resume);
      if (index >= 0) queue.splice(index, 1);
      reject(new Error("Queue timeout"));
    }, 5000);
    queue.push(resume);
  });
}
function release() {
  const next = queue.shift();
  if (next) next();
  else active--;
}
async function download(url: URL, address: string) {
  return new Promise<Buffer>((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    const req = httpsRequest(
      url,
      { method: "GET", family: 4, lookup: (_host, _options, callback) => callback(null, address, 4) },
      (res) => {
        // No redirects: never forward a request to a second, unchecked destination.
        if (res.statusCode !== 200 || Number(res.headers["content-length"]) > 25 * 1024 * 1024) {
          res.destroy();
          reject(new Error("Invalid upstream response"));
          return;
        }
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 25 * 1024 * 1024) {
            req.destroy(new Error("Image too large"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => resolve(Buffer.concat(chunks)));
        res.on("error", reject);
      },
    );
    const timer = setTimeout(() => req.destroy(new Error("Image timeout")), 7000);
    req.on("close", () => clearTimeout(timer));
    req.on("error", reject);
    req.end();
  });
}
export async function downloadRemotePhoto(url: URL, signal?: AbortSignal) {
  let acquired = false;
  try {
    await slot();
    acquired = true;
    if (signal?.aborted) throw new Error("Aborted");
    const resolver = new Resolver({ timeout: 2000, tries: 1 });
    const addresses = await resolver.resolve4(url.hostname);
    if (!addresses.length || addresses.some((x) => !publicIpv4(x))) throw new UnsafePhotoAddress();
    // Pin the checked address in the HTTPS connection to prevent DNS rebinding.
    const bytes = await trace.getTracer("lhl76-http").startActiveSpan("HTTP external", async (span) => {
      try {
        return await download(url, addresses[0]);
      } catch (error) {
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        span.end();
      }
    });
    return bytes;
  } finally {
    if (acquired) release();
  }
}
