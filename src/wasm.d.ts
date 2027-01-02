// Written by scripts/build.mjs, in two forms: bytes, or a compiled module on Workers.
declare module "#wasm" {
  export default function wasm(): Uint8Array<ArrayBuffer> | WebAssembly.Module;
}
