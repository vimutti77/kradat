/**
 * Names that CFF fonts do not contain because every reader knows them
 * (Adobe Technical Note 5176, Appendices A and C).
 */

import { namedEncoding } from "./encodings";

/** Behind the glyphs of the standard encoding, which come first */
const MORE_STRINGS =
  "onesuperior logicalnot mu trademark Eth onehalf plusminus Thorn onequarter divide brokenbar " +
  "degree thorn threequarters twosuperior registered minus eth multiply threesuperior copyright " +
  "Aacute Acircumflex Adieresis Agrave Aring Atilde Ccedilla Eacute Ecircumflex Edieresis Egrave " +
  "Iacute Icircumflex Idieresis Igrave Ntilde Oacute Ocircumflex Odieresis Ograve Otilde Scaron " +
  "Uacute Ucircumflex Udieresis Ugrave Yacute Ydieresis Zcaron aacute acircumflex adieresis " +
  "agrave aring atilde ccedilla eacute ecircumflex edieresis egrave iacute icircumflex idieresis " +
  "igrave ntilde oacute ocircumflex odieresis ograve otilde scaron uacute ucircumflex udieresis " +
  "ugrave yacute ydieresis zcaron exclamsmall Hungarumlautsmall dollaroldstyle dollarsuperior " +
  "ampersandsmall Acutesmall parenleftsuperior parenrightsuperior twodotenleader onedotenleader " +
  "zerooldstyle oneoldstyle twooldstyle threeoldstyle fouroldstyle fiveoldstyle sixoldstyle " +
  "sevenoldstyle eightoldstyle nineoldstyle commasuperior threequartersemdash periodsuperior " +
  "questionsmall asuperior bsuperior centsuperior dsuperior esuperior isuperior lsuperior " +
  "msuperior nsuperior osuperior rsuperior ssuperior tsuperior ff ffi ffl parenleftinferior " +
  "parenrightinferior Circumflexsmall hyphensuperior Gravesmall Asmall Bsmall Csmall Dsmall " +
  "Esmall Fsmall Gsmall Hsmall Ismall Jsmall Ksmall Lsmall Msmall Nsmall Osmall Psmall Qsmall " +
  "Rsmall Ssmall Tsmall Usmall Vsmall Wsmall Xsmall Ysmall Zsmall colonmonetary onefitted rupiah " +
  "Tildesmall exclamdownsmall centoldstyle Lslashsmall Scaronsmall Zcaronsmall Dieresissmall " +
  "Brevesmall Caronsmall Dotaccentsmall Macronsmall figuredash hypheninferior Ogoneksmall " +
  "Ringsmall Cedillasmall questiondownsmall oneeighth threeeighths fiveeighths seveneighths " +
  "onethird twothirds zerosuperior foursuperior fivesuperior sixsuperior sevensuperior " +
  "eightsuperior ninesuperior zeroinferior oneinferior twoinferior threeinferior fourinferior " +
  "fiveinferior sixinferior seveninferior eightinferior nineinferior centinferior dollarinferior " +
  "periodinferior commainferior Agravesmall Aacutesmall Acircumflexsmall Atildesmall " +
  "Adieresissmall Aringsmall AEsmall Ccedillasmall Egravesmall Eacutesmall Ecircumflexsmall " +
  "Edieresissmall Igravesmall Iacutesmall Icircumflexsmall Idieresissmall Ethsmall Ntildesmall " +
  "Ogravesmall Oacutesmall Ocircumflexsmall Otildesmall Odieresissmall OEsmall Oslashsmall " +
  "Ugravesmall Uacutesmall Ucircumflexsmall Udieresissmall Yacutesmall Thornsmall Ydieresissmall " +
  "001.000 001.001 001.002 001.003 Black Bold Book Light Medium Regular Roman Semibold";

let strings: string[] | undefined;

/** The standard strings by their number. */
export const cffStrings = (): string[] =>
  (strings ??= [
    ".notdef",
    ...namedEncoding("StandardEncoding").filter(name => name !== undefined),
    ...MORE_STRINGS.split(" "),
  ]);

/** The predefined sets of glyphs, as ranges of string numbers */
const CHARSETS = [
  "0-228",
  "0-1 229-238 13-15 99 239-248 27-28 249-266 109-110 267-318 158 155 163 319-326 150 164 169 327-378",
  "0-1 231-232 235-238 13-15 99 239-248 27-28 249-251 253-266 109-110 267-270 272 300-302 305 " +
    "314-315 158 155 163 320-326 150 164 169 327-346",
];

export const cffCharset = (id: number): number[] =>
  CHARSETS[id].split(" ").flatMap(range => {
    const [first, last = first] = range.split("-").map(Number);

    return Array.from({ length: last - first + 1 }, (_, i) => first + i);
  });
