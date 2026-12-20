// iPad Safari refuses to reserve the 4 GB of WebAssembly memory that the speech/vision engine
// (onnxruntime) asks for up front, failing with "RangeError: Out of memory" even though the
// models need far less. This caps the reservation. Import it BEFORE the engine loads.
export function capWasmMemory(maxMB) {
  const maxPages = Math.floor((maxMB * 1024 * 1024) / 65536);
  const Orig = WebAssembly.Memory;
  if (Orig.__lunaCapped) return;
  function CappedMemory(desc) {
    if (desc && typeof desc.maximum === 'number' && desc.maximum > maxPages) {
      console.info(`Luna: capped WebAssembly memory reservation from ${Math.round(desc.maximum / 16)} MB to ${maxMB} MB`);
      desc = { ...desc, maximum: Math.max(maxPages, desc.initial || 0) };
    }
    return new Orig(desc);
  }
  CappedMemory.prototype = Orig.prototype;
  CappedMemory.__lunaCapped = true;
  WebAssembly.Memory = CappedMemory;
}
