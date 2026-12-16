// Next may bundle the upload and VK routes separately in the same process.
const host = globalThis as typeof globalThis & { lhlUploadSlots?: Set<symbol> };
const active = (host.lhlUploadSlots ??= new Set<symbol>());

export function acquireUploadSlot() {
  if (active.size >= 2) return null;
  const key = Symbol();
  active.add(key);
  return () => {
    active.delete(key);
  };
}
