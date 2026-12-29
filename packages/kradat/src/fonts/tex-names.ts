/**
 * Names of glyphs in the fonts of TeX: Computer Modern and the symbols of the American
 * Mathematical Society. The list of Adobe does not have them, and many papers say nothing else
 * about their text.
 *
 * A space without width is for glyphs that are only a part of a sign, or nothing at all.
 */

import { textOfName } from "./glyph-names";

const NAMES = `
  visiblespace ␣ compwordmark \u200b cwm \u200b Germandbls ẞ

  circlecopyrt © circleR ® circleS Ⓢ Yen ¥ lscript ℓ planckover2pi ℏ planckover2pi1 ℏ
  Digamma ϝ Finv Ⅎ Gmir ⅁ Omegainv ℧ beth ℶ daleth ℸ complement ∁
  epsilon1 ϵ epsiloninv ϶ pi1 ϖ rho1 ϱ

  dotplus ∔ diamondmath ⋄ star ⋆ dividemultiply ⋇ integerdivide ∖
  circleminus ⊖ circledivide ⊘ circledot ⊙ circlering ⊚ circleasterisk ⊛
  squareplus ⊞ squareminus ⊟ squaremultiply ⊠ squaredot ⊡
  coproduct ∐ wreathproduct ≀ unionmulti ⊎ unionsq ⊔ intersectionsq ⊓ uniondbl ⋓ intersectiondbl ⋒
  latticetop ⊤ intercal ⊺ orunderscore ⊻ nand ⊼ perpcorrespond ⩞ uprise ⋎ downfall ⋏
  multiopenleft ⋋ multiopenright ⋌ multicloseleft ⋉ multicloseright ⋊

  equivasymptotic ≍ revasymptequal ⋍ similarequal ≃ revsimilar ∽ equalorsimilar ≂ approxorequal ≊
  circleequal ≗ ringinequal ≖ defines ≜ equalsdots ≑ equaldotrightleft ≓ equaldotleftright ≒
  difference ≏ geomequivalent ≎
  lessmuch ≪ greatermuch ≫ lessdot ⋖ greaterdot ⋗ lessdblequal ≦ greaterdblequal ≧
  lessorequalslant ⩽ greaterorequalslant ⩾ equalorless ⪕ equalorgreater ⪖
  lessorsimilar ≲ greaterorsimilar ≳ lessorapproxeql ⪅ greaterorapproxeql ⪆
  lessequalgreater ⋚ greaterlessequal ⋛ lessdbleqlgreater ⪋ greaterdbleqlless ⪌
  follows ≻ precedesequal ⪯ followsequal ⪰ precedesorcurly ≼ followsorcurly ≽
  precedesorequal ≾ followsorequal ≿ equalorprecedes ⋞ equalorfollows ⋟
  subsetdbl ⋐ supersetdbl ⋑ subsetdblequal ⫅ supersetdblequal ⫆ subsetsqequal ⊑ supersetsqequal ⊒
  squareimage ⊏ squareoriginal ⊐ owner ∋ between ≬ multimap ⊸ fork ⋔
  turnstileleft ⊢ turnstileright ⊣ satisfies ⊨ forces ⊩ forcesbar ⊪

  negationslash \u0338 notfollows ⊁ notlessequal ≰ notgreaterequal ≱
  notlessorslnteql ⩽\u0338 notgreaterorslnteql ⩾\u0338 notlessdblequal ≦\u0338 notgreaterdblequal ≧\u0338
  notprecedesoreql ⪯\u0338 notfollowsoreql ⪰\u0338 notsimilar ≁ notapproxequal ≇
  lessnotequal ⪇ greaternotequal ⪈ lessornotequal ≨ greaterornotequal ≩
  lessornotdbleql ≨ greaterornotdbleql ≩ lessornotsimilar ⋦ greaterornotsimilar ⋧
  lessnotdblequal ⪉ greaternotdblequal ⪊ precedeornoteqvlnt ⋨ followornoteqvlnt ⋩
  precedenotslnteql ⪵ follownotslnteql ⪶ precedenotdbleqv ⪹ follownotdbleqv ⪺
  notsubsetoreql ⊊ notsupersetoreql ⊋ subsetnoteql ⊊ supersetnoteql ⊋
  notsubsetordbleql ⫅\u0338 notsupersetordbleql ⫆\u0338 notsubseteql ⊈ notsuperseteql ⊉
  subsetornotdbleql ⫋ supersetornotdbleql ⫌ subsetornoteql ⫋ supersetornoteql ⫌
  notbar ∤ notshortbar ∤ notshortparallel ∦ barshort ∣ parallelshort ∥ notexistential ∄
  notturnstile ⊬ notsatisfies ⊭ notforces ⊮ notforcesextra ⊯
  nottriangleleft ⋪ nottriangleright ⋫ nottriangeqlleft ⋬ nottriangeqlright ⋭
  notarrowleft ↚ notarrowright ↛ notarrowboth ↮
  notdblarrowleft ⇍ notdblarrowright ⇏ notdblarrowboth ⇎

  arrowbothv ↕ arrowdblbothv ⇕ mapsto ↦ arrowhookleft ↪ arrowhookright ↩
  arrownortheast ↗ arrowsoutheast ↘ arrownorthwest ↖ arrowsouthwest ↙
  arrowlefttophalf ↼ arrowleftbothalf ↽ arrowrighttophalf ⇀ arrowrightbothalf ⇁
  harpoonupright ↾ harpoondownright ⇂ harpoonupleft ↿ harpoondownleft ⇃
  harpoonleftright ⇌ harpoonrightleft ⇋ arrowparrleftright ⇆ arrowparrrightleft ⇄
  dblarrowheadright ↠ dblarrowheadleft ↞ dblarrowup ⇈ dblarrowdwn ⇊
  arrowtailright ↣ arrowtailleft ↢ arrowtripleright ⇛ arrowtripleleft ⇚
  arrowaxisright ⇢ arrowaxisleft ⇠ axisshort -
  shiftleft ↰ shiftright ↱ squiggleright ⇝ squiggleleftright ↭ curlyleft ↫ curlyright ↬
  clockwise ↻ anticlockwise ↺ archleftdown ↶ archrightdown ↷

  square □ squaresolid ■ squaresmallsolid ▪ diamondsolid ⧫ check ✓ maltesecross ✠
  triangle △ triangleinv ▽ triangleleft ◁ triangleright ▷
  trianglesolid ▲ triangledownsld ▼ triangleleftsld ◀ trianglerightsld ▶
  triangleleftequal ⊴ trianglerightequal ⊵ angbracketleft ⟨ angbracketright ⟩
  measuredangle ∡ sphericalangle ∢ primereverse ‵ upslope ╱ downslope ╲
  rightanglenw ⌜ rightanglene ⌝ rightanglesw ⌞ rightanglese ⌟
  slurbelow ⌣ slurabove ⌢ smile ⌣ frown ⌢ tie ⁀ flat ♭ natural ♮ sharp ♯

  radicalbt √ radicalvertex \u200b radicaltp \u200b bracehtipdownleft \u200b
  bracehtipdownright \u200b bracehtipupleft \u200b bracehtipupright \u200b
  arrowtp ↑ arrowbt ↓ arrowdbltp ⇑ arrowdblbt ⇓ vextendsingle ⏐ vextenddouble ‖ arrowvertexdbl ‖ contintegral ∮ hat ˆ vector \u20d7
`;

/** The big and small forms of a sign, such as "parenleftbigg" */
const SIZES = /(?:big|Big|bigg|Bigg|text|display|wide|wider|widest)$/;

let texts: Map<string, string> | undefined;

function readNames(): Map<string, string> {
  const words = NAMES.trim().split(/\s+/);

  return new Map(words.flatMap((name, i) => (i % 2 === 0 ? [[name, words[i + 1]] as const] : [])));
}

/** The text that the name of a glyph stands for in the fonts of TeX. */
export function textOfTexName(name: string): string | undefined {
  texts ??= readNames();

  const sign = name.replace(SIZES, "");

  return texts.get(name) ?? (sign === name ? undefined : (textOfName(sign) ?? texts.get(sign)));
}
