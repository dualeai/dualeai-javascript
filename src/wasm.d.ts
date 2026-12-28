// Written by scripts/build.mjs, in two forms: bytes, or a compiled module on Workers.
declare module "#wasm" {
  const wasm: Uint8Array<ArrayBuffer> | WebAssembly.Module;
  export default wasm;
}
