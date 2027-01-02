import { bytesOf, makePdf, ONE_PAGE, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import type { PdfError } from "./errors";
import { decodeStream } from "./filters";
import { type EncryptionAlgorithm, type ProtectPdfOptions, rc4, Security } from "./security";
import { ObjectStore } from "./store";
import { PdfDict, PdfName, PdfStream, PdfString } from "./values";
import { writeFile, writeUpdate } from "./writer";

const ID = Uint8Array.of(1, 2, 3, 4);

/** Everyone can open it */
const OPEN: ProtectPdfOptions = { permissions: { print: false } };

function encrypt(options: ProtectPdfOptions, objectStreams = false): Uint8Array {
  const store = ObjectStore.open(
    makePdf({
      objects: {
        ...ONE_PAGE,
        1: "<</Type/Catalog/Pages 2 0 R/Secret(in a string)/Data 4 0 R/Metadata 5 0 R/Sig 6 0 R>>",
        4: streamSource("in a stream"),
        5: streamSource("in the metadata", "/Type/Metadata"),
        6: "<</Type/Sig/ByteRange[0 1 2 3]/Contents<abcd>/Name(signer)>>",
      },
      trailer: "/ID[<01020304><01020304>]",
    }),
  );

  return writeFile(store, { objectStreams, security: Security.create(options, ID) }).bytes;
}

const errorCode = (call: () => unknown): string | undefined => {
  try {
    call();
  } catch (error) {
    return (error as PdfError).code;
  }

  return undefined;
};

const secrets = (store: ObjectStore): string[] => {
  const root = store.trailer.dict("Root");

  return [
    root?.text("Secret") ?? "",
    textOf(root?.stream("Data")?.data ?? new Uint8Array(0)),
    textOf(root?.stream("Metadata")?.data ?? new Uint8Array(0)),
    root?.dict("Sig")?.text("Name") ?? "",
  ];
};

const PLAIN = ["in a string", "in a stream", "in the metadata", "signer"];

describe("rc4", () => {
  it("gives the published result", () => {
    // From the Wikipedia article on RC4
    expect([...rc4(bytesOf("Key"), bytesOf("Plaintext"))]).toEqual([
      0xbb, 0xf3, 0x16, 0xe8, 0xd9, 0x40, 0xaf, 0x0a, 0xd3,
    ]);
  });
});

// Whoever protects a document would not know that it still allows everything
describe("permissions that cannot be", () => {
  for (const permissions of [{ printing: false }, { print: "no" }, { print: 0 }, { print: null }]) {
    it(`are an error, also in production: ${JSON.stringify(permissions)}`, () => {
      const options = { permissions } as unknown as ProtectPdfOptions;

      expect(errorCode(() => Security.create(options, ID))).toBe("invalid-use");
    });
  }

  it("are not those that nobody says anything about", () => {
    const { permissions } = Security.create({ permissions: { print: undefined, copy: false } }, ID);

    expect(permissions.print).toBe(true);
  });
});

for (const algorithm of ["aes-256", "aes-128", "rc4-128"] satisfies EncryptionAlgorithm[]) {
  describe(algorithm, () => {
    // Everyone could open the document, and nobody was told
    it("is an error if it protects nothing", () => {
      for (const options of [
        {},
        { permissions: { print: true, copy: undefined } },
        // It gives all permissions, which everyone has already
        { ownerPassword: "owner" },
        // Such as a setting that is missing
        { userPassword: undefined, permissions: { print: false } },
        { userPassword: "" },
        { userPassword: 1234 },
        // This one opened the document with all permissions, whatever the other password was
        { userPassword: "user", ownerPassword: "" },
        { userPassword: "user", ownerPassword: 1234 },
      ]) {
        const all = { ...options, algorithm } as unknown as ProtectPdfOptions;

        expect(errorCode(() => Security.create(all, ID))).toBe("invalid-use");
      }
    });

    const file = encrypt({ algorithm, userPassword: "user", ownerPassword: "owner" });

    it("hides everything but the signature", () => {
      const text = textOf(file);

      for (const secret of PLAIN) {
        expect(text).not.toContain(secret);
      }

      expect(text).toContain("/Contents<abcd>");
    });

    it("opens with either password", () => {
      const asUser = ObjectStore.open(file, { password: "user" });
      const asOwner = ObjectStore.open(file, { password: "owner" });

      expect(secrets(asUser)).toEqual(PLAIN);
      expect(secrets(asOwner)).toEqual(PLAIN);
      expect(asUser.security?.isOwner).toBe(false);
      expect(asOwner.security?.isOwner).toBe(true);
    });

    it("does not open without one, or with a wrong one", () => {
      expect(errorCode(() => ObjectStore.open(file))).toBe("password");
      expect(errorCode(() => ObjectStore.open(file, { password: "User" }))).toBe("password");
    });

    it("opens without a password if only the owner has one", () => {
      const open = encrypt({ algorithm, permissions: { copy: false, print: false } }, true);
      const { security } = ObjectStore.open(open);

      expect(secrets(ObjectStore.open(open))).toEqual(PLAIN);
      expect(security?.isOwner).toBe(false);
      expect(security?.permissions).toEqual({
        print: false,
        modify: true,
        copy: false,
        annotate: true,
        fillForms: true,
        accessibility: true,
        assemble: true,
        printHighQuality: true,
      });
    });

    it("stays encrypted when the file is written again", () => {
      const store = ObjectStore.open(file, { password: "user" });

      store.trailer.dict("Root")?.set("Secret", PdfString.ofText("in an update"));

      for (const { bytes } of [
        writeUpdate(store),
        writeFile(store, { security: store.security }),
      ]) {
        expect(textOf(bytes)).not.toContain("in an update");
        expect(secrets(ObjectStore.open(bytes, { password: "owner" }))).toEqual([
          "in an update",
          ...PLAIN.slice(1),
        ]);
      }
    });

    // The other objects were not in the new file, so nobody could open it anymore
    it("stays encrypted if the file has its settings in other objects", () => {
      let next = 90;
      const others: string[] = [];
      const divided = textOf(file).replace(
        /\/(CF|P)\s?(<<.*?>>>>|-\d+)/g,
        (_, key: string, value: string) => {
          others.push(`${++next} 0 obj\n${value}\nendobj\n`);

          return `/${key} ${next} 0 R`;
        },
      );
      const store = ObjectStore.open(
        // Without the table, whose positions are wrong now
        bytesOf(divided.replace("startxref", `${others.join("")}startxxxx`)),
        { password: "user" },
      );

      expect(others.length).toBeGreaterThan(0);

      for (const objectStreams of [true, false]) {
        const { bytes } = writeFile(store, { security: store.security, objectStreams });

        expect(secrets(ObjectStore.open(bytes, { password: "user" }))).toEqual(PLAIN);
      }
    });

    it("sees no changes where there are none", () => {
      const store = ObjectStore.open(file, { password: "user" });

      store.numbers().forEach(num => store.get(num));

      expect(store.changes().size).toBe(0);
    });

    it("can be removed", () => {
      const store = ObjectStore.open(file, { password: "user" });

      expect(secrets(ObjectStore.open(writeFile(store).bytes))).toEqual(PLAIN);
    });

    it("takes passwords that all viewers write in the same way", () => {
      const passwords = ["pässwörd", "pa\u0308ss", "€ „Ł“", "\xfe\xffa", "x".repeat(200)];

      for (const password of [...passwords, ...(algorithm === "aes-256" ? ["รหัสผ่าน"] : [])]) {
        const bytes = encrypt({ algorithm, userPassword: password });

        expect(secrets(ObjectStore.open(bytes, { password }))).toEqual(PLAIN);
      }
    });

    it("works when the table is gone", () => {
      const damaged = bytesOf(
        textOf(encrypt({ ...OPEN, algorithm }, true)).replace("startxref", "startxxxx"),
      );

      expect(secrets(ObjectStore.open(damaged))).toEqual(PLAIN);
    });
  });
}

describe("Security", () => {
  it("can leave the metadata readable", () => {
    for (const algorithm of ["aes-256", "aes-128"] satisfies EncryptionAlgorithm[]) {
      const file = encrypt({ algorithm, plainMetadata: true, userPassword: "x" });

      expect(textOf(file)).toContain("in the metadata");
      expect(secrets(ObjectStore.open(file, { password: "x" }))).toEqual(PLAIN);
    }
  });

  it("does not take a password without a letter that somebody can see", () => {
    // Nothing is left of it, because these do not count
    for (const userPassword of ["\u200b", "\u00ad\u2060"]) {
      expect(errorCode(() => Security.create({ userPassword }, ID))).toBe("invalid-use");
    }
  });

  // Kradat opened its own files, but PDF.js did not, because the standard has no bytes for these letters
  it("does not take a password that the older algorithms cannot write", () => {
    for (const algorithm of ["aes-128", "rc4-128"] satisfies EncryptionAlgorithm[]) {
      expect(() => Security.create({ algorithm, userPassword: "a รหัส" }, ID)).toThrow(
        `The userPassword cannot have the character "ร" with the algorithm ${algorithm}. Use aes-256`,
      );
      expect(() =>
        Security.create({ algorithm, userPassword: "a", ownerPassword: "🔑" }, ID),
      ).toThrow('The ownerPassword cannot have the character "🔑"');
    }
  });

  it("opens files that Kradat 0.6.0 made with such a password", () => {
    // The bytes that it wrote: "รห" in UTF-16
    const file = encrypt({ algorithm: "aes-128", userPassword: "\xfe\xff\x0e\x23\x0e\x2b" });

    expect(secrets(ObjectStore.open(file, { password: "รห" }))).toEqual(PLAIN);
  });

  it("treats passwords that look the same as the same", () => {
    // é as one character and as two, and a no-break space
    const file = encrypt({ userPassword: "caf\u00e9 1" });

    expect(secrets(ObjectStore.open(file, { password: "cafe\u0301\u00a01" }))).toEqual(PLAIN);
  });

  it("leaves streams alone that say so", () => {
    const security = Security.create(OPEN, ID);
    const stream = new PdfStream(
      new PdfDict({ Filter: [PdfName.of("Crypt")] }),
      bytesOf("not a secret"),
    );

    expect((security.encrypt(stream, 1, 0) as PdfStream).data).toEqual(stream.data);
  });

  it("finds the method of a stream also in another object", () => {
    const security = Security.create(OPEN, ID);

    security.dict.set("StmF", PdfName.of("Identity"));

    const store = ObjectStore.open(makePdf({ objects: ONE_PAGE }));
    const params = store.add(new PdfDict({ Name: PdfName.of("StdCF") }));
    const stream = new PdfStream(
      new PdfDict({ Filter: [PdfName.of("Crypt")], DecodeParms: [params] }),
      bytesOf("a secret"),
    );
    const { data } = Security.open(security.dict, ID).encrypt(stream, 1, 0) as PdfStream;

    // It stayed as it was
    expect(textOf(data)).not.toContain("a secret");
  });

  it("reads the metadata of old versions, which cannot say that it is not encrypted", () => {
    const file = textOf(encrypt({ ...OPEN, algorithm: "rc4-128" }));
    const changed = file.replace(/\/V 2\b/, "/V 2/EncryptMetadata false");

    expect(changed).not.toBe(file);
    expect(secrets(ObjectStore.open(bytesOf(changed)))).toEqual(PLAIN);
  });

  // Acrobat writes this for metadata that everybody can read. With another password, it was still not encrypted
  it("does not leave them alone with another protection", () => {
    const file = makePdf({
      objects: {
        ...ONE_PAGE,
        1: "<</Type/Catalog/Pages 2 0 R/Data 4 0 R/Metadata 5 0 R>>",
        4: streamSource("<41>", "/Filter[/Crypt/AHx]/DecodeParms[<</Name/Identity>> null]"),
        5: streamSource("in the metadata", "/Type/Metadata/Filter/Crypt"),
      },
    });
    const store = ObjectStore.open(file);
    const security = Security.create({ userPassword: "new" }, ID);
    const { bytes } = writeFile(store, { objectStreams: false, security });
    const root = ObjectStore.open(bytes, { password: "new" }).trailer.dict("Root")!;

    expect(textOf(bytes)).not.toContain("in the metadata");
    expect(textOf(bytes)).not.toContain("<41>");
    expect(textOf(root.stream("Metadata")!.data)).toBe("in the metadata");
    expect(textOf(decodeStream(root.stream("Data")!).data)).toBe("A");
  });

  it("survives data that is not a multiple of 16 bytes, or empty", () => {
    const security = Security.create(OPEN, ID);
    const { data } = security.encrypt(
      new PdfStream(new PdfDict(), bytesOf("a".repeat(40))),
      1,
      0,
    ) as PdfStream;
    const decrypt = (bytes: Uint8Array): string =>
      textOf((security.decrypt(new PdfStream(new PdfDict(), bytes), 1, 0) as PdfStream).data);

    expect(decrypt(data)).toBe("a".repeat(40));
    expect(decrypt(data.subarray(0, 45))).toBe("a".repeat(16));
    expect(decrypt(data.subarray(0, 10))).toBe("");
    expect(decrypt(new Uint8Array(0))).toBe("");
  });

  it("uses the method for attachments, if there is one", () => {
    const { dict } = Security.create(OPEN, ID);

    // Like "encrypt only file attachments" in Acrobat
    dict.set("StmF", PdfName.of("Identity")).set("StrF", PdfName.of("Identity"));
    dict.set("EFF", PdfName.of("StdCF"));

    const security = Security.open(dict, ID);
    const encrypt = (type: string): string => {
      const stream = new PdfStream(new PdfDict({ Type: PdfName.of(type) }), bytesOf("data"));

      return textOf((security.encrypt(stream, 1, 0) as PdfStream).data);
    };

    expect(encrypt("XObject")).toBe("data");
    expect(encrypt("EmbeddedFile")).not.toBe("data");
  });

  // The whole page got into the dictionary, with streams, which cannot be written there
  it("takes only what belongs to it from damaged files", () => {
    for (const number of [3, 4]) {
      const file = textOf(encrypt({ ...OPEN, algorithm: "aes-128" })).replace(
        /\/Length (128|16)\b/g,
        `/Length ${number} 0 R`,
      );
      const store = ObjectStore.open(bytesOf(file));
      const { bytes } = writeFile(store, { security: store.security });

      expect(textOf(bytes)).toMatch(/\/CFM\s*\/AESV2/);
      expect(textOf(bytes)).not.toMatch(/\/Length\s*<</);
      expect(secrets(store)).toEqual(PLAIN);
      expect(secrets(ObjectStore.open(bytes))).toEqual(PLAIN);
    }
  });

  it("does not know other kinds of protection", () => {
    const code = errorCode(() =>
      Security.open(new PdfDict({ Filter: PdfName.of("Adobe.PubSec"), V: 4 }), ID),
    );

    expect(code).toBe("unsupported");
  });
});
