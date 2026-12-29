// Written by scripts/build.mjs from resources/trusted_roots.pem: the root public keys of Duale AI, as PEM text.
declare module "#shipped-roots" {
  const roots: string;
  export default roots;
}
