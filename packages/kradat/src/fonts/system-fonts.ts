/**
 * What the glyphs of fonts of Windows stand for, by their number. Files can name such a font
 * without having it, and show its glyphs by number. Often nothing else in them says what is there.
 *
 * Read from the fonts themselves, where all styles of a font agree on it.
 */

import { macGlyphOrder } from "./encodings";
import { textOfName } from "./glyph-names";
import { readRuns, type Runs } from "./runs";

const charsBetween = (first: number, last: number): string =>
  String.fromCharCode(...Array.from({ length: last - first + 1 }, (_, i) => first + i));

/** The order of Mac OS, which most fonts start with. The others go on in their own way after it */
const common = (): Runs => [
  [
    3,
    macGlyphOrder()
      .slice(3)
      .map(name =>
        // The euro took the place of another sign, and Windows has no logo of Apple
        name === "currency" ? "€" : name === "apple" ? "" : (textOfName(name) ?? ""),
      ),
  ],
];

const arial = (): Runs => [
  ...common(),
  [
    172,
    "ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ‡∙‚„‰ÂÊÁËÈÍÎÏÌÓÔÒÚÛÙıˆ˜ˉ˘˙˚¸˝˛ˇŁłŠšŽž¦ÐðÝýÞþ−×¹²³½¼¾₣ĞğİŞşĆćČčđ" + "¯·",
  ],
  [
    258,
    "ĂăĄąĎďĐĘęĚěĹĺĽľĿŀŃńŇňŐőŔŕŘřŚśŢţŤťŮůŰűŹźŻżΓΘΦαδεστφ‗‼ⁿ₧←↑→↓↔↕↨∟∩≡⌂⌐⌠⌡─│┌┐└┘├┤┬┴┼═║╒╓╔" +
      "╕╖╗╘╙╚╛╜╝╞╟╠╡╢╣╤╥╦╧╨╩╪╫╬▀▄█▌▐░▒▓■▬▲►▼◄○◘◙☺☻☼♀♂♠♣♥♦♪♫Ĳĳŉ′″℅ℓ□▪▫●◦ĀāĈĉĊċĒēĔĕĖėĜĝĠġĢģĤĥ" +
      "ĦħĨĩĪīĬĭĮįĴĵĶķĸĻļŅņŊŋŌōŎŏŖŗŜŝŦŧŨũŪūŬŭŲųŴŵŶŷſǺǻǼǽǾǿ·ẀẁẂẃẄẅỲỳ‛‾₤℮⅛⅜⅝⅞  ",
  ],
  [495, "΄΅ΆΈΉΊΌΎΏΐΑΒΔΕΖΗΙΚΛΜΝΞΟΠΡΣΤΥΧΨΩΪΫάέήίΰβγζηθικλμνξορςυχψωϊϋόύώ"],
  [
    556,
    "ЁЂЃЄЅІЇЈЉЊЋЌЎЏАБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдежзийклмнопрстуфхцчшщъыьэюяёђѓєѕі" +
      "їјљњћќўџҐґ―№π",
  ],
  // Hebrew
  [653, charsBetween(0x05b0, 0x05b9) + charsBetween(0x05bb, 0x05c3)],
  [672, charsBetween(0x05d0, 0x05ea) + charsBetween(0x05f0, 0x05f4) + "₪"],
];

/** In the order of the alphabet, with the glyphs for small capitals and the like in between */
const calibri = (): Runs => [
  [3, [" "]],
  [
    4,
    "AÀÁÂÃÄĀĂÅǺĄÆǼBCĆĈČĊÇDĎĐÐEÈÉÊĚËĒĔĖĘFGĜĞĠĢHĤĦIÌÍÎĨÏĪĬİĮĲJĴKĶLĹĽĻŁĿMNŃŇÑŅŊOÒÓÔÕÖŌŎŐØǾŒP" +
      "ÞQRŔŘŖSŚŜŠŞȘTŤȚŦUÙÚÛŨÜŪŬŮŰŲVWẀẂŴẄXYỲÝŶŸZŹŽŻ",
  ],
  [258, "aàáâãäāăåǻąæǽbcćĉčċç"],
  [282, "dďđðeèéêěëēĕėęf  ﬀ  ﬁ"],
  [312, "ﬃ"],
  [327, "ﬂ   ﬄ"],
  [336, "gĝğġģ"],
  [346, "hĥħiìíîĩïīĭįıĳ jȷĵkķĸlĺľļłŀmnńňñņŉŋoòóôõöōŏőøǿœpþqrŕřŗsśŝšşș  ßſtťțŧ"],
  [437, "uùúûũüūŭůűųvwẁẃŵẅxyỳýŷÿzźžżªº"],
  [480, "ⁿ"],
  [
    493,
    "`  \u0300 ´  \u0301 ˆ  \u0302 ˇ  \u030c \u0315˜  \u0303 ¨   \u0308 ¯  \u0304 ˘  \u0306 ˚  \u030a",
  ],
  [543, "˝  \u030b ˙   \u0307 ¸\u0327˛\u0328  ΑΆΒΓΔΕΈΖΗΉΘΙΊΪΚΛΜΝΞΟΌΠΡΣΤΥΎΫΦΧΨΩΏ"],
  [
    626,
    "αάβ γδεέζηήθ ιίϊΐκλμνξ οόπρσςτυύϋΰφ χψωώ΄ ΅\u0344·  ;ʹ͵АБВГЃҐДЕЀЁЖЗИЙЍІЇЈКЌЛЉМНЊОѲПРСЅТУЎ" +
      "ѴФХЦЏЧШЩЪЫЬЭЄЮЯЂЋѢ",
  ],
  [780, "аб вгѓґ д еѐёжзийѝіїјкќлљмнњоѳп рсѕт уўѵфхцџчшщъыьэєюяђћѣ"],
  [842, "!¡ ?¿ ‽"],
  [853, ",;:.…‘’  “”  ‚„‹›  «»  / |¦\\ - – — ― _•· ()[]{}"],
  [910, "*†‡§¶ ^~'\"&  @  ©℗®™℠°¤ € $ ¢ £  ¥"],
  [949, "℅№#"],
  [1004, "0123456789⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎"],
  [1064, "⁄⅟½⅓¼⅕⅙⅛⅔⅖¾⅗⅜⅘⅚⅝⅞%‰  +−×÷=≠≈<>±≤≥¬℮ℓ∞∂∫√∆Ωµ∏∑◊←→↑↓↗↖↘↙↔↕"],
  [1140, "ẠẢẤẦẨẪẬẮẰẲẴẶẸẺẼẾỀỂỄỆỈỊỌỎỐỒỔỖỘƠỚỜỞỠỢỤỦƯỨỪỬỮỰỴỸỶạảấầẩ"],
  // Two and three letters in one glyph
  [332, ["ft"]],
  [335, ["fft"]],
  [414, ["tf", "ti"]],
  [425, ["tt", "ttf", "tti"]],
  // Figures of other widths and heights
  ...[954, 964, 974, 984, 994].map(first => [first, "0123456789"] as const),
];

/** Up to which glyph the fonts have the same order as the others */
const FAMILIES: ReadonlyArray<readonly [order: () => Runs, last: number, families: string]> = [
  [arial, 704, "arial timesnewroman couriernew"],
  [arial, 257, "georgia microsoftsansserif sylfaen tahoma verdana"],
  [
    common,
    257,
    "arialblack bookantiqua bookmanoldstyle century centurygothic impact monotypecorsiva",
  ],
  [common, 209, "comicsansms franklingothicmedium garamond trebuchetms"],
  [common, 187, "lucidaconsole lucidasansunicode"],
  [common, 171, "arialnarrow"],
  [common, 137, "segoeui"],
  [calibri, Infinity, "calibri calibrilight"],
];

/** The texts of glyphs in a font of Windows, by the name that PDF files have for it. */
export function textsOfSystemFont(name: string): ReadonlyMap<number, string> | undefined {
  // Such as "TimesNewRomanPS-BoldMT" and "Arial,Bold". Damaged files can have very long ones
  const family = name
    .slice(0, 100)
    .toLowerCase()
    .replace(/[^a-z]/g, "")
    .replace(/(?:ps|mt|bold|italic)+$/, "");
  const found = FAMILIES.find(([, , families]) => families.split(" ").includes(family));

  return found && readRuns(found[0](), found[1]);
}
