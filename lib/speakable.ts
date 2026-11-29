/**
 * Speakable text — turns Genie's written reply into something that
 * sounds natural when read out loud, in English.
 *
 * The written bubble keeps the full answer; the spoken version is a
 * simplified transform of it:
 *  - numbers become words, including decimals ("41.2" -> "forty-one
 *    point two"), negatives and percents;
 *  - dollar amounts become words ("$1,234" -> "one thousand two hundred
 *    thirty-four dollars");
 *  - a few acronyms are spelled letter by letter ("API" -> "A P I");
 *  - markdown, bullets and symbols are stripped;
 *  - the result is split into short sentence chunks so Genie speaks
 *    with natural pauses instead of one long robotic utterance.
 *
 * Pure functions — no browser APIs — so they are unit-tested directly.
 */

const EN_ONES = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
  "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen",
  "seventeen", "eighteen", "nineteen",
];
const EN_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

function under100(n: number): string {
  if (n < 20) return EN_ONES[n];
  const t = Math.floor(n / 10);
  const o = n % 10;
  return o === 0 ? EN_TENS[t] : `${EN_TENS[t]} ${EN_ONES[o]}`;
}

function integerToWords(n: number): string {
  if (n === 0) return "zero";
  if (n < 0) return `minus ${integerToWords(-n)}`;
  if (n < 100) return under100(n);
  if (n < 1000) {
    const h = Math.floor(n / 100);
    const rest = n % 100;
    return rest === 0 ? `${EN_ONES[h]} hundred` : `${EN_ONES[h]} hundred ${under100(rest)}`;
  }
  if (n < 1_000_000) {
    const th = Math.floor(n / 1000);
    const rest = n % 1000;
    return rest === 0
      ? `${integerToWords(th)} thousand`
      : `${integerToWords(th)} thousand ${integerToWords(rest)}`;
  }
  if (n < 1_000_000_000) {
    const m = Math.floor(n / 1_000_000);
    const rest = n % 1_000_000;
    return rest === 0
      ? `${integerToWords(m)} million`
      : `${integerToWords(m)} million ${integerToWords(rest)}`;
  }
  return String(n);
}

function numberToWords(raw: string): string {
  const n = Number(raw.replace(/,/g, ""));
  if (!Number.isFinite(n)) return raw;
  if (raw.includes(".")) {
    const [intPart, fracPart] = raw.split(".");
    const intN = Number(intPart.replace(/,/g, ""));
    const fracWords = (fracPart ?? "")
      .split("")
      .map((d) => EN_ONES[Number(d)] ?? d)
      .join(" ");
    return `${integerToWords(intN)} point ${fracWords}`;
  }
  return integerToWords(n);
}

const SPELL_OUT = new Set(["API", "MCP", "URL", "JSON", "CLI", "SDK", "SSO", "PR"]);

/** Expand one token for speech. Trailing punctuation is peeled off
 * first so "$5,400." and "100." still expand, then put back. */
function speakToken(token: string): string {
  const punct = token.match(/([,.!?;:]+)$/);
  const core = punct ? token.slice(0, -punct[1].length) : token;
  const tail = punct ? punct[1] : "";
  if (!core) return token;
  if (SPELL_OUT.has(core)) return `${core.split("").join(" ")}${tail}`;
  // "$1,234.56" -> words + "dollars"; "$0.84" -> "zero point eight four dollars".
  const dollar = core.match(/^\$([\d,]+(?:\.\d+)?)$/);
  if (dollar) return `${numberToWords(dollar[1])} dollars${tail}`;
  // "42%" -> "forty-two percent".
  const pct = core.match(/^([\d,]+(?:\.\d+)?)%$/);
  if (pct) return `${numberToWords(pct[1])} percent${tail}`;
  // "80/100" -> "80 out of 100".
  const slash = core.match(/^(\d+)\/(\d+)$/);
  if (slash) return `${numberToWords(slash[1])} out of ${numberToWords(slash[2])}${tail}`;
  // Plain numbers, including "80+" -> "80 plus".
  const plus = core.match(/^([\d,]+(?:\.\d+)?)\+$/);
  if (plus) return `${numberToWords(plus[1])} plus${tail}`;
  if (/^-?[\d,]+(?:\.\d+)?$/.test(core)) return `${numberToWords(core)}${tail}`;
  return token;
}

/** Strip markdown/bullets and expand numbers/acronyms into words. */
export function toSpeakableText(text: string): string {
  let s = text
    .replace(/[*_#`>]+/g, "")
    .replace(/^\s*[-•\d]+\.\s+/gm, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/&[a-z]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  s = s
    .split(" ")
    .map(speakToken)
    .join(" ")
    .replace(/\s+([,.!?;:])/g, "$1");
  return s;
}

/** Split speakable text into short sentence chunks for natural pauses. */
export function toSpeakableChunks(text: string): string[] {
  const speakable = toSpeakableText(text);
  const chunks = speakable
    .split(/(?<=[.!?])\s+/)
    .map((c) => c.trim())
    .filter(Boolean);
  return chunks.length ? chunks : [speakable];
}
