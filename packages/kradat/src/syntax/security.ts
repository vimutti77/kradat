/** Password protection (ISO 32000-1, 7.6, and ISO 32000-2, 7.6 for AES-256). */

import { ascii, randomBytes, sameBytes } from "./bytes";
import { decryptCbc, encryptCbc, md5, sha256, sha384, sha512 } from "./crypto";
import { needWord, PdfError, type Words } from "./errors";
import { encodePdfDoc, encodeText } from "./text-string";
import {
  deref,
  isName,
  passwordNeeded,
  PdfDict,
  PdfName,
  PdfStream,
  PdfString,
  type PdfValue,
} from "./values";

type Method = "none" | "rc4" | "aes-128" | "aes-256";

/** The algorithm that encrypts a document */
export type EncryptionAlgorithm = "aes-256" | "aes-128" | "rc4-128";

/**
 * What people may do if they open the document with the user password. All permissions default to
 * true.
 */
export interface Permissions {
  /** Print, at least in low quality. Defaults to true */
  print?: boolean;
  /** Print in full quality. Defaults to true */
  printHighQuality?: boolean;
  /** Change the document in ways that the other permissions do not cover. Defaults to true */
  modify?: boolean;
  /** Copy text and pictures. Defaults to true */
  copy?: boolean;
  /** Add and change comments. Defaults to true */
  annotate?: boolean;
  /** Fill in form fields and sign. Defaults to true */
  fillForms?: boolean;
  /** Extract text for people with disabilities. Defaults to true */
  accessibility?: boolean;
  /** Insert, delete and rotate pages. Defaults to true */
  assemble?: boolean;
}

/** What a bit has to be set for (Table 22) */
const PERMISSION_BITS: Readonly<Record<keyof Permissions, number>> = {
  print: 1 << 2,
  modify: 1 << 3,
  copy: 1 << 4,
  annotate: 1 << 5,
  fillForms: 1 << 8,
  accessibility: 1 << 9,
  assemble: 1 << 10,
  printHighQuality: 1 << 11,
};

const REVISIONS = { "aes-256": 6, "aes-128": 4, "rc4-128": 3 } satisfies Words<EncryptionAlgorithm>;

export interface ProtectPdfOptions {
  /**
   * The password to open the document. Without it, everyone can open the document, with the
   * `permissions`. If you pass the option with an empty or `undefined` value, there is an error,
   * because a missing setting would leave the document open
   */
  userPassword?: string;
  /**
   * The password that opens the document with all permissions. Without it, Kradat uses a random
   * password, so nobody can do this
   */
  ownerPassword?: string;
  /**
   * What people may do if they open the document with the user password. Without it, everything is
   * allowed
   */
  permissions?: Permissions;
  /**
   * The encryption algorithm. Only use the others for viewers from before 2008. With them, passwords
   * can only have the letters of Western European languages. Defaults to `aes-256`
   */
  algorithm?: EncryptionAlgorithm;
  /**
   * Whether to leave the metadata readable for search engines, which `rc4-128` does not support.
   * Defaults to false
   */
  plainMetadata?: boolean;
}

/**
 * What a document allows, as a number. Something that is not known has to stop: it would be allowed,
 * and whoever protects a document would not know.
 */
function writePermissions(permissions: Permissions = {}): number {
  const known: Readonly<Record<string, number>> = PERMISSION_BITS;
  // Bits that have no meaning have to be 1, except for the first two
  let bits = -4;

  for (const [name, isAllowed] of Object.entries(permissions)) {
    const bit = known[needWord(known, name, "name of a permission")];

    if (isAllowed === false) {
      bits &= ~bit;
    } else if (isAllowed !== true && isAllowed !== undefined) {
      throw new PdfError("invalid-use", `The permission "${name}" has to be true or false`);
    }
  }

  return bits;
}

/** Fills passwords up to 32 bytes (Algorithm 2) */
const PADDING = Uint8Array.of(
  ...[
    0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  ],
  ...[
    0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
  ],
);

const NO_IV = new Uint8Array(16);

function concat(...parts: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;

  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }

  return all;
}

const int32 = (value: number): Uint8Array =>
  Uint8Array.of(value, value >> 8, value >> 16, value >> 24);

export function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const state = Uint8Array.from({ length: 256 }, (_, i) => i);
  const out = new Uint8Array(data.length);

  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + state[i] + key[i % key.length]) & 0xff;
    [state[i], state[j]] = [state[j], state[i]];
  }

  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 0xff;

    const a = state[i];

    j = (j + a) & 0xff;

    const b = state[j];

    state[i] = b;
    state[j] = a;
    out[n] = data[n] ^ state[(a + b) & 0xff];
  }

  return out;
}

/** The first 16 bytes are the initialization vector (7.6.2) */
function decryptAes(key: Uint8Array, data: Uint8Array): Uint8Array {
  // Some writers leave empty strings empty, and damaged data has odd lengths
  const length = data.length - (data.length % 16);

  if (length < 32) {
    return new Uint8Array(0);
  }

  const plain = decryptCbc(key, data.subarray(0, 16), data.subarray(16, length));
  const padding = plain[plain.length - 1];

  // With wrong padding, better too much data than none
  return padding >= 1 && padding <= 16 ? plain.subarray(0, plain.length - padding) : plain;
}

function encryptAes(key: Uint8Array, data: Uint8Array): Uint8Array {
  const iv = randomBytes(16);
  // Always at least one byte, and each says how many there are
  const padding = 16 - (data.length % 16);

  return concat(iv, encryptCbc(key, iv, concat(data, new Uint8Array(padding).fill(padding))));
}

/** What the encryption dictionary says, by revision */
interface Settings {
  revision: number;
  keyLength: number;
  owner: Uint8Array;
  user: Uint8Array;
  permissions: number;
  id: Uint8Array;
  encryptMetadata: boolean;
}

const pad = (password: Uint8Array): Uint8Array => concat(password, PADDING).subarray(0, 32);

/** Algorithm 2: the file key from the user password, for revisions 2 to 4. */
function fileKey(password: Uint8Array, settings: Settings): Uint8Array {
  const { revision, keyLength } = settings;

  let hash = md5(
    concat(
      pad(password),
      settings.owner.subarray(0, 32),
      int32(settings.permissions),
      settings.id,
      revision >= 4 && !settings.encryptMetadata ? int32(-1) : new Uint8Array(0),
    ),
  );

  for (let i = 0; i < 50 && revision >= 3; i++) {
    hash = md5(hash.subarray(0, keyLength));
  }

  return hash.subarray(0, keyLength);
}

/** Encrypt 20 times, each time with another change to the key (Algorithms 3, 5 and 7). */
const rc4Rounds = (key: Uint8Array, data: Uint8Array, rounds: number[]): Uint8Array =>
  rounds.reduce(
    (result, round) =>
      rc4(
        key.map(byte => byte ^ round),
        result,
      ),
    data,
  );

const ROUNDS = Array.from({ length: 20 }, (_, round) => round);

/** Algorithms 4 and 5: the entry U, which shows whether a key is right. */
function userEntry(key: Uint8Array, { revision, id }: Settings): Uint8Array {
  return revision === 2
    ? rc4(key, PADDING)
    : concat(rc4Rounds(key, md5(concat(PADDING, id)), ROUNDS), new Uint8Array(16));
}

/** Algorithm 3: the key that protects the user password in the entry O. */
function ownerKey(password: Uint8Array, { revision, keyLength }: Settings): Uint8Array {
  let hash = md5(pad(password));

  for (let i = 0; i < 50 && revision >= 3; i++) {
    hash = md5(hash);
  }

  return hash.subarray(0, keyLength);
}

/** ISO 32000-2, Algorithm 2.B: the slow hash of revision 6. Revision 5 is SHA-256 alone. */
function hashPassword(
  revision: number,
  password: Uint8Array,
  salt: Uint8Array,
  userEntry: Uint8Array,
): Uint8Array {
  let hash = sha256(concat(password, salt, userEntry));

  if (revision < 6) {
    return hash;
  }

  for (let round = 0, lastByte = 0; round < 64 || lastByte > round - 32; round++) {
    const block = concat(password, hash, userEntry);
    const repeated = new Uint8Array(block.length * 64);

    for (let i = 0; i < 64; i++) {
      repeated.set(block, i * block.length);
    }

    const encrypted = encryptCbc(hash.subarray(0, 16), hash.subarray(16, 32), repeated);
    // The first 16 bytes as a number, modulo 3. 256 is 1 modulo 3, so the sum will do
    const remainder = encrypted.subarray(0, 16).reduce((sum, byte) => sum + byte, 0) % 3;

    hash = [sha256, sha384, sha512][remainder](encrypted);
    lastByte = encrypted[encrypted.length - 1];
  }

  return hash.subarray(0, 32);
}

/** A password as bytes. There is more than one way, and writers do not agree. */
function passwordBytes(password: string, revision: number): Uint8Array[] {
  const encoder = new TextEncoder();

  if (revision >= 5) {
    // SASLprep, as far as it matters: compatible forms, plain spaces, no invisible characters
    const prepared = password
      .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
      .replace(/\p{Zs}/gu, " ")
      .normalize("NFKC");

    return [prepared, password].map(text => encoder.encode(text).subarray(0, 127));
  }

  // Kradat wrote UTF-16 until version 0.6.0, for all that has no other bytes
  return [
    encodePdfDoc(password.normalize("NFC")) ?? [],
    encodeText(password),
    encoder.encode(password),
  ].flatMap(bytes => (bytes instanceof Uint8Array ? bytes : []));
}

/**
 * A password for a new file. Everyone could open it with an empty one, also if the other password is a good
 * one, and nobody would notice. Some become empty here, such as one of only invisible characters.
 */
function newPassword(password: unknown, algorithm: EncryptionAlgorithm, name: string): Uint8Array {
  const text = typeof password === "string" ? password : "";
  const [bytes] = passwordBytes(text, REVISIONS[algorithm]);

  if (bytes.length === 0) {
    throw new PdfError(
      "invalid-use",
      `The ${name} has to be a text that is not empty. The document is not protected`,
    );
  }

  // The standard has no bytes for the others (7.6.3.3), so other programs could not open the document. PDF.js does not
  // know some that it does have either, such as "€"
  if (algorithm !== "aes-256" && !encodePdfDoc(text.normalize("NFC"))) {
    const letter = Array.from(text.normalize("NFC")).find(char => !encodePdfDoc(char));

    throw new PdfError(
      "invalid-use",
      `The ${name} cannot have the character "${letter}" with the algorithm ${algorithm}. Use aes-256. The document is not protected`,
    );
  }

  return bytes;
}

/**
 * The encryption dictionary with everything that it refers to in it. Other objects can be encrypted
 * themselves, and then nobody could find out how to read them.
 *
 * Damaged files can refer to anything there, also to a page, and through it to the whole file. But the
 * only dictionaries it can have are `CF`, and those in `CF` (tables 20, 21 and 25).
 */
function inOne(dict: PdfDict, depth = 0): PdfDict {
  const copy = new PdfDict();

  for (const key of dict.keys()) {
    const value = dict.get(key);

    if (!(value instanceof PdfDict)) {
      copy.set(key, value instanceof PdfStream || Array.isArray(value) ? undefined : value);
    } else if (depth === 1 || (depth === 0 && key === "CF")) {
      copy.set(key, inOne(value, depth + 1));
    }
  }

  return copy;
}

/** Encrypts and decrypts the objects of a file. */
export class Security {
  private constructor(
    /** The dictionary for the trailer */
    readonly dict: PdfDict,
    /** Undefined if it takes the password to know it, and the document can be opened without */
    private readonly key: Uint8Array | undefined,
    private readonly stringMethod: Method,
    private readonly streamMethod: Method,
    private readonly encryptMetadata: boolean,
    /** Whether the owner password was given, which allows everything */
    readonly isOwner: boolean,
  ) {}

  /** Whether nobody gave the password, which only some streams need, such as attached files. */
  get isLocked(): boolean {
    return this.key === undefined;
  }

  /** What the document allows without the owner password. */
  get permissions(): Required<Permissions> {
    const bits = this.dict.number("P") ?? -1;
    const allows = (name: keyof Permissions): boolean => (bits & PERMISSION_BITS[name]) !== 0;

    return {
      print: allows("print"),
      printHighQuality: allows("printHighQuality"),
      modify: allows("modify"),
      copy: allows("copy"),
      annotate: allows("annotate"),
      fillForms: allows("fillForms"),
      accessibility: allows("accessibility"),
      assemble: allows("assemble"),
    };
  }

  /**
   * Read an encryption dictionary. Throws `password` if the password is not right, or if there is none, but the texts or
   * the pages need it.
   */
  static open(inFile: PdfDict, id: Uint8Array, password = ""): Security {
    const dict = inOne(inFile);
    const version = dict.number("V") ?? 0;
    const revision = dict.number("R") ?? 0;

    if (dict.name("Filter") !== "Standard" || version < 1 || version > 5 || revision > 6) {
      throw new PdfError(
        "unsupported",
        `The document has a protection that Kradat does not support: ${dict.name("Filter")}, version ${version}`,
      );
    }

    const [stringMethod, streamMethod] = ["StrF", "StmF"].map(entry =>
      version < 4 ? "rc4" : methodOf(dict, dict.name(entry) ?? "Identity"),
    );

    const settings: Settings = {
      revision,
      keyLength: keyLengthOf(dict, version),
      owner: dict.string("O")?.bytes ?? new Uint8Array(0),
      user: dict.string("U")?.bytes ?? new Uint8Array(0),
      // Sometimes written as an unsigned number
      permissions: (dict.number("P") ?? 0) | 0,
      id,
      // Older versions do not have it, and encrypt all streams (table 20)
      encryptMetadata: version < 4 || (dict.bool("EncryptMetadata") ?? true),
    };

    for (const bytes of passwordBytes(password, revision)) {
      const match =
        revision >= 5 ? unlockAes256(dict, settings, bytes) : unlockWithMd5(settings, bytes);

      if (match) {
        return new Security(
          dict,
          match.key,
          stringMethod,
          streamMethod,
          settings.encryptMetadata,
          match.isOwner,
        );
      }
    }

    // Acrobat encrypts only the attachments if somebody wants that, and viewers open these files without asking
    if (password === "" && stringMethod === "none" && streamMethod === "none") {
      return new Security(
        dict,
        undefined,
        stringMethod,
        streamMethod,
        settings.encryptMetadata,
        false,
      );
    }

    throw new PdfError(
      "password",
      password === "" ? "The document needs a password" : "The password is wrong",
    );
  }

  /** Make sure that a new stream can be encrypted. Otherwise, only saving the document would find out. */
  checkKeyFor({ dict }: PdfStream): void {
    if (this.isLocked && this.methodFor(dict) !== "none") {
      throw passwordNeeded();
    }
  }

  /** Protect a document. */
  static create(options: ProtectPdfOptions, id: Uint8Array): Security {
    const { plainMetadata = false } = options;
    // Nobody could open the document, or everyone could
    const algorithm = needWord(
      REVISIONS,
      options.algorithm ?? "aes-256",
      "algorithm of a protected document",
    );
    const revision = REVISIONS[algorithm];
    // One that is undefined can be a setting that is missing, and is not the same as none
    const hasUser = "userPassword" in options;
    const user = hasUser
      ? newPassword(options.userPassword, algorithm, "userPassword")
      : new Uint8Array(0);
    const owner =
      options.ownerPassword === undefined
        ? randomBytes(32)
        : newPassword(options.ownerPassword, algorithm, "ownerPassword");
    const permissions = writePermissions(options.permissions);

    if (!hasUser && permissions === writePermissions()) {
      throw new PdfError(
        "invalid-use",
        "This would not protect the document, because everybody could open and change it. Use a userPassword, or set permissions to false",
      );
    }

    const dict = new PdfDict({
      Filter: PdfName.of("Standard"),
      V: { "aes-256": 5, "aes-128": 4, "rc4-128": 2 }[algorithm],
      R: revision,
      Length: algorithm === "aes-256" ? 256 : 128,
      P: permissions,
      EncryptMetadata: plainMetadata && revision >= 4 ? false : undefined,
    });

    if (revision >= 4) {
      dict.set("StmF", PdfName.of("StdCF"));
      dict.set("StrF", PdfName.of("StdCF"));
      dict.set(
        "CF",
        new PdfDict({
          StdCF: new PdfDict({
            CFM: PdfName.of(revision === 6 ? "AESV3" : "AESV2"),
            AuthEvent: PdfName.of("DocOpen"),
            Length: revision === 6 ? 32 : 16,
          }),
        }),
      );
    }

    const settings: Settings = {
      revision,
      keyLength: 16,
      owner: new Uint8Array(0),
      user: new Uint8Array(0),
      permissions,
      id,
      encryptMetadata: !(plainMetadata && revision >= 4),
    };
    let key: Uint8Array;

    if (revision === 6) {
      key = randomBytes(32);
      lockAes256(dict, settings, key, user, owner);
    } else {
      settings.owner = rc4Rounds(ownerKey(owner, settings), pad(user), ROUNDS);
      key = fileKey(user, settings);
      dict.set("O", new PdfString(settings.owner, true));
      dict.set("U", new PdfString(userEntry(key, settings), true));
    }

    const method = algorithm === "rc4-128" ? "rc4" : algorithm;

    return new Security(dict, key, method, method, settings.encryptMetadata, true);
  }

  /** Decrypt the strings and data of an object that was just read. */
  decrypt(value: PdfValue, num: number, gen: number): PdfValue {
    const read = this.apply(value, num, gen, decryptBytes);

    if (read instanceof PdfStream && this.isLocked && this.methodFor(read.dict) !== "none") {
      read.lock = { generation: gen };
    }

    return read;
  }

  /** An encrypted copy of an object. */
  encrypt(value: PdfValue, num: number, gen: number): PdfValue {
    if (value instanceof PdfStream && !value.lock) {
      this.checkKeyFor(value);
    }

    return this.apply(value, num, gen, encryptBytes);
  }

  private apply(
    value: PdfValue,
    num: number,
    gen: number,
    change: (method: Method, key: Uint8Array, data: Uint8Array) => Uint8Array,
  ): PdfValue {
    const stringKey = this.objectKey(this.stringMethod, num, gen);

    const visit = (item: PdfValue): PdfValue => {
      if (item instanceof PdfString) {
        return new PdfString(change(this.stringMethod, stringKey, item.bytes), item.hex);
      }

      if (Array.isArray(item)) {
        return item.map(visit);
      }

      return item instanceof PdfDict ? visitDict(item) : item;
    };

    const visitDict = (dict: PdfDict): PdfDict => {
      const copy = new PdfDict();
      // The bytes of a signature are never encrypted
      const isSignature = dict.has("ByteRange");

      for (const [key, entry] of dict.entries()) {
        copy.set(key, isSignature && key === "Contents" ? entry : visit(entry));
      }

      return copy;
    };

    if (!(value instanceof PdfStream)) {
      return visit(value);
    }

    // Cross-reference streams have to be readable before the key is known
    if (isName(value.dict.raw("Type"), "XRef")) {
      return value;
    }

    // Without the key, the data stays as it is
    const method = this.isLocked ? "none" : this.methodFor(value.dict);

    return new PdfStream(
      visitDict(value.dict),
      change(method, this.objectKey(method, num, gen), value.rawData),
    );
  }

  private methodFor(dict: PdfDict): Method {
    if (!this.encryptMetadata && isName(dict.raw("Type"), "Metadata")) {
      return "none";
    }

    if (isName(dict.raw("Type"), "EmbeddedFile") && this.dict.has("EFF")) {
      return methodOf(this.dict, this.dict.name("EFF") ?? "Identity");
    }

    const filter = dict.get("Filter");
    const params = dict.get("DecodeParms");
    const [first, firstParams] = [filter, params].map(item =>
      Array.isArray(item) ? deref(item[0]) : item,
    );

    // The stream can choose a method of its own
    return isName(first, "Crypt")
      ? methodOf(
          this.dict,
          (firstParams instanceof PdfDict ? firstParams.name("Name") : undefined) ?? "Identity",
        )
      : this.streamMethod;
  }

  /** Algorithm 1: every object has a key of its own, except with AES-256. */
  private objectKey(method: Method, num: number, gen: number): Uint8Array {
    const { key: whole = new Uint8Array(0) } = this;

    if (method === "aes-256" || method === "none") {
      return whole;
    }

    // With crypt filters, writers fill up a shorter key, which the specification does not say
    const key = this.dict.number("V") === 4 ? concat(whole, NO_IV).subarray(0, 16) : whole;

    return md5(
      concat(
        key,
        int32(num).subarray(0, 3),
        int32(gen).subarray(0, 2),
        ascii(method === "aes-128" ? "sAlT" : ""),
      ),
    ).subarray(0, Math.min(16, key.length + 5));
  }
}

const decryptBytes = (method: Method, key: Uint8Array, data: Uint8Array): Uint8Array =>
  method === "none" ? data : method === "rc4" ? rc4(key, data) : decryptAes(key, data);

const encryptBytes = (method: Method, key: Uint8Array, data: Uint8Array): Uint8Array =>
  method === "none" ? data : method === "rc4" ? rc4(key, data) : encryptAes(key, data);

/** The method of a crypt filter (7.6.5). */
function methodOf(dict: PdfDict, name: string): Method {
  if (name === "Identity") {
    return "none";
  }

  const method = dict.dict("CF")?.dict(name)?.name("CFM") ?? "None";
  const known: Record<string, Method> = {
    None: "none",
    V2: "rc4",
    AESV2: "aes-128",
    AESV3: "aes-256",
  };

  if (!(method in known)) {
    throw new PdfError("unsupported", `Unknown encryption method: ${method}`);
  }

  return known[method];
}

/** In bytes. The file has it in bits, but some writers use bytes. */
function keyLengthOf(dict: PdfDict, version: number): number {
  if (version === 1) {
    return 5;
  }

  if (version === 5) {
    return 32;
  }

  const filter = version === 4 ? dict.dict("CF")?.dict(dict.name("StmF") ?? "") : undefined;

  if (version === 4 && filter?.name("CFM") !== "V2") {
    return 16;
  }

  const length = version === 4 ? (filter?.number("Length") ?? 128) : (dict.number("Length") ?? 40);

  return Math.min(16, Math.max(5, length >= 40 ? length >> 3 : length));
}

interface Unlocked {
  key: Uint8Array;
  isOwner: boolean;
}

function unlockWithMd5(settings: Settings, password: Uint8Array): Unlocked | undefined {
  const tryUser = (user: Uint8Array): Uint8Array | undefined => {
    const key = fileKey(user, settings);
    // Only the first 16 bytes have a meaning since revision 3
    const checked = settings.revision === 2 ? 32 : 16;

    return sameBytes(
      userEntry(key, settings).subarray(0, checked),
      settings.user.subarray(0, checked),
    )
      ? key
      : undefined;
  };

  // The entry O has the user password in it, protected with the owner password
  const protectedUser = settings.owner.subarray(0, 32);
  const key = ownerKey(password, settings);
  const user =
    settings.revision === 2
      ? rc4(key, protectedUser)
      : rc4Rounds(key, protectedUser, ROUNDS.toReversed());
  const ownerMatch = tryUser(user);

  if (ownerMatch) {
    return { key: ownerMatch, isOwner: true };
  }

  const userMatch = tryUser(password);

  return userMatch && { key: userMatch, isOwner: false };
}

/** ISO 32000-2, Algorithm 2.A. Entries have a hash, a salt to check and a salt for the key. */
function unlockAes256(
  dict: PdfDict,
  { revision, owner, user }: Settings,
  password: Uint8Array,
): Unlocked | undefined {
  const userData = user.subarray(0, 48);

  for (const [entry, encryptedKey, extra] of [
    [owner, "OE", userData],
    [user, "UE", new Uint8Array(0)],
  ] as const) {
    const hash = hashPassword(revision, password, entry.subarray(32, 40), extra);
    const wrapped = dict.string(encryptedKey)?.bytes.subarray(0, 32);

    if (sameBytes(hash, entry.subarray(0, 32)) && wrapped?.length === 32) {
      const wrapKey = hashPassword(revision, password, entry.subarray(40, 48), extra);

      return {
        key: decryptCbc(wrapKey, NO_IV, wrapped),
        isOwner: encryptedKey === "OE",
      };
    }
  }

  return undefined;
}

/** ISO 32000-2, Algorithms 8 to 10. */
function lockAes256(
  dict: PdfDict,
  { revision, permissions, encryptMetadata }: Settings,
  key: Uint8Array,
  user: Uint8Array,
  owner: Uint8Array,
): void {
  const lock = (password: Uint8Array, extra: Uint8Array): [Uint8Array, Uint8Array] => {
    const [checkSalt, keySalt] = [randomBytes(8), randomBytes(8)];

    return [
      concat(hashPassword(revision, password, checkSalt, extra), checkSalt, keySalt),
      encryptCbc(hashPassword(revision, password, keySalt, extra), NO_IV, key),
    ];
  };

  const [userEntry, userKey] = lock(user, new Uint8Array(0));
  const [ownerEntry, ownerKey] = lock(owner, userEntry);
  const check = concat(
    int32(permissions),
    int32(-1),
    ascii(encryptMetadata ? "Tadb" : "Fadb"),
    randomBytes(4),
  );

  dict.set("U", new PdfString(userEntry, true));
  dict.set("UE", new PdfString(userKey, true));
  dict.set("O", new PdfString(ownerEntry, true));
  dict.set("OE", new PdfString(ownerKey, true));
  // This should be in ECB mode, which is the same for a single block
  dict.set("Perms", new PdfString(encryptCbc(key, NO_IV, check), true));
}
