// The roots that the SDK trusts: it uses the key of a service only when one of them signed it. By default, those of
// Duale AI that this version ships; otherwise those of a file, for an installation of Duale AI that runs elsewhere.
import { HpkeError, initialize, isInitialized, ServerKey } from "#hpke-http";
import SHIPPED_ROOTS from "#shipped-roots";
import wasm from "#wasm";
import { ConfigurationError, DualeAIConnectionError, type DualeAIError } from "./exceptions.js";
import { nodeFs, nodePath } from "./runtime.js";
import { isObject, toHex } from "./wire.js";

/** A file of root public keys, and the setting that names it, such as `DUALEAI_TRUSTED_ROOTS_FILE`. */
export interface RootsFile {
  readonly setting: string;
  readonly path: string;
}
export interface TrustedRoots {
  /** One text that holds every root public key. */
  readonly text: string;
  /** Each as `python -m hpke_http.keys show` prints it: `sha256:` and 64 hexadecimal digits. */
  readonly fingerprints: readonly string[];
  /** Null for the roots that this version ships. Otherwise with its absolute path. */
  readonly file: RootsFile | null;
}
/** What a host says in place of a file: each SDK that shares it can have the same roots in another one. */
export const FILE_OF_A_HOST: RootsFile = { setting: "the SDK", path: "the roots that the SDK trusts" };

export function shippedRoots(): Promise<TrustedRoots> {
  return rootsOf(SHIPPED_ROOTS, null);
}

export async function fileRoots({ setting, path: given }: RootsFile): Promise<TrustedRoots> {
  if (nodeFs === undefined || nodePath === undefined) {
    throw wrong(`${setting} names a file, and this runtime has no file system.`);
  }
  const path = nodePath.resolve(given);
  let text: string;
  try {
    // A folder or a device, such as one that never ends, is not read.
    if (!(await nodeFs.promises.stat(path)).isFile()) throw wrong(`${setting} names ${path}, which is not a file.`);
    text = await nodeFs.promises.readFile(path, "utf8");
  } catch (error) {
    if (error instanceof ConfigurationError) throw error;
    const code: unknown = isObject(error) ? Reflect.get(error, "code") : undefined;
    if (code === "ENOENT") throw wrong(`${setting} names ${path}, which does not exist.`);
    throw wrong(
      `${setting} names ${path}, which this process cannot read${typeof code === "string" ? ` (${code})` : ""}.`,
    );
  }
  return rootsOf(text, { setting, path });
}

/** Starts the encryption once in each thread that uses it: from bytes, or on Workers from a compiled module. */
export async function startEncryption(): Promise<void> {
  try {
    if (!isInitialized()) await initialize(wasm());
  } catch (cause) {
    const message =
      "The encryption of the SDK, which is WebAssembly, could not start. In a page, its content security policy needs 'wasm-unsafe-eval'.";
    throw new ConfigurationError(message, { cause });
  }
}

/** Checks the label of each block, then asks the encryption whether the text holds only roots. */
async function rootsOf(text: string, file: RootsFile | null): Promise<TrustedRoots> {
  const labels = Array.from(text.matchAll(/-----BEGIN ([^\r\n]*?)-----/g), ([, label]) => label ?? "");
  if (labels.some((label) => label.includes("PRIVATE KEY"))) {
    throw refused(file, "holds a private key: the SDK never reads one. Give the root public key file instead");
  }
  if (labels.length === 0) throw refused(file, "holds no root public key. Give the root public key file");
  if (labels.some((label) => label.includes("CERTIFICATE"))) {
    throw refused(file, "holds a certificate. Give the root public key file instead");
  }
  if (labels.some((label) => label !== "PUBLIC KEY")) {
    throw refused(file, "holds a key that is not a root public key. Give the root public key file instead");
  }
  await startEncryption();
  if (encryptionRefuses(text)) throw refused(file, "holds a root public key that is damaged, or of another kind");
  // The encryption accepted the text, so each block is whole base64.
  const blocks = text.matchAll(/-----BEGIN PUBLIC KEY-----(.*?)-----END PUBLIC KEY-----/gs);
  const digests = await Promise.all(
    Array.from(blocks, ([, body = ""]) => {
      const der = Uint8Array.from(atob(body.replace(/\s/g, "")), (character) => character.charCodeAt(0));
      return crypto.subtle.digest("SHA-256", der);
    }),
  );
  return { text, fingerprints: digests.map((digest) => `sha256:${toHex(digest)}`), file };
}

/** The encryption reads the roots before the record, so an empty record fails with this code only for refused roots. */
function encryptionRefuses(text: string): boolean {
  try {
    ServerKey.fromRecord(new Uint8Array(0), [text]);
  } catch (error) {
    return error instanceof HpkeError && error.code === "invalid_configuration";
  }
  return false;
}

/** The error of a key that the SDK refuses, before the request is sent. `cause` is the one of the encryption. */
export function keyRefusal(
  cause: Error & { readonly code: string },
  endpoint: string,
  roots: TrustedRoots,
): DualeAIError | undefined {
  switch (cause.code) {
    case "untrusted_key": {
      const { file } = roots;
      const signers = file === null ? "the roots of Duale AI that this version of the SDK knows" : file.path;
      const repair =
        file === null
          ? 'Install a newer version of the SDK. For an installation of Duale AI in your own infrastructure, set "trustedRootsFile" or DUALEAI_TRUSTED_ROOTS_FILE to its root public key file.'
          : `Ask the administrator of the installation for its root public key file, and give it to ${file.setting}.`;
      return new ConfigurationError(
        `The key of ${endpoint} is signed by none of ${signers} (trusted roots: ${roots.fingerprints.join(", ")}). ${repair} If something on the way, such as a proxy, replaced the key, it can also have seen the service token: replace that token. Your request was not sent.`,
        { cause },
      );
    }
    case "unsupported_key_record":
      return new ConfigurationError(
        `The key of ${endpoint} has a version or a type that this version of the SDK cannot read. Install the version of the SDK that the administrator of the installation gives, or the latest one. Your request was not sent.`,
        { cause },
      );
    case "expired_key":
      return new DualeAIConnectionError(
        `The key of ${endpoint} is past its end date, by the clock of this machine. Check that clock. Otherwise, the administrator of the installation must give the service a new key. Your request was not sent.`,
        // Each try asks for the key again: it passes once the service has a new one, or the clock is right.
        { cause, retryable: true },
      );
    default:
      return undefined;
  }
}

/** Never quotes the file: what it holds can be a private key. */
function refused(file: RootsFile | null, reason: string): ConfigurationError {
  if (file === null)
    return wrong("The roots that this version of the SDK ships cannot be used. Install another version.");
  return wrong(`${file.setting} names ${file.path}, which ${reason}.`);
}
function wrong(message: string): ConfigurationError {
  return new ConfigurationError(message, {});
}
