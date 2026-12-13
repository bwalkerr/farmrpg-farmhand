import {
  ALL_CODES,
  Attempt,
  Code,
  codeToString,
  generateGuess,
  getHints,
  Hint,
  isCorrect,
} from "./vault";

const fail = (message: string): never => {
  throw new Error(`❌ ${message}`);
};

const parse = (code: string): Code => [...code].map(Number) as unknown as Code;
const show = (code: string, guess: string): string =>
  getHints(parse(code), parse(guess))
    .map((hint) =>
      // eslint-disable-next-line no-nested-ternary
      hint === Hint.CORRECT ? "B" : hint === Hint.CLOSE ? "Y" : "G"
    )
    .join("");

// The game's yellow rule, from its wiki's worked examples (code 1123).
const RULE_CASES: [string, string, string][] = [
  ["1123", "1111", "BBYY"],
  ["1123", "3330", "YYYG"],
  ["1123", "3003", "GGGB"],
  ["1123", "3333", "GGGB"],
  // two 9s: every wrong-place 9 is yellow, even with both blues found
  ["9295", "9999", "BYBY"],
];
for (const [code, guess, expected] of RULE_CASES) {
  const actual = show(code, guess);
  if (actual !== expected) {
    fail(`hints for ${guess} against ${code}: got ${actual}, want ${expected}`);
  }
  console.log(`ok   ${guess} vs ${code} -> ${actual}`);
}
// the wiki: 0033 against 0300 shows two yellow 3s
if (show("0300", "0033").slice(2) !== "YY") {
  fail(`0033 vs 0300 should end YY, got ${show("0300", "0033")}`);
}

// Solve a spread of codes, including repeated digits, and report the tries.
const solve = (code: Code): number => {
  const attempts: Attempt[] = [];
  for (let tries = 1; tries <= 12; tries++) {
    const guess = generateGuess(attempts);
    const hints = getHints(code, guess);
    if (isCorrect(hints)) {
      return tries;
    }
    attempts.push({ guess, hints });
  }
  return fail(`${codeToString(code)} not solved in 12 tries`);
};

const STEP = Number(process.env.VAULT_STEP ?? 37);
const tally = new Map<number, number>();
let total = 0;
let count = 0;
for (let index = 0; index < ALL_CODES.length; index += STEP) {
  const tries = solve(ALL_CODES[index]);
  tally.set(tries, (tally.get(tries) ?? 0) + 1);
  total += tries;
  count++;
}
for (const code of ["1111", "0001", "9999", "1123", "0300", "7007"]) {
  const tries = solve(parse(code));
  tally.set(tries, (tally.get(tries) ?? 0) + 1);
  total += tries;
  count++;
}
const within = (limit: number): number =>
  [...tally].filter(([tries]) => tries <= limit).reduce((s, [, n]) => s + n, 0);
console.log(
  `\nSolved ${count} codes: average ${(total / count).toFixed(2)} tries, ` +
    `${((100 * within(4)) / count).toFixed(1)}% within 4, ` +
    `${((100 * within(5)) / count).toFixed(1)}% within 5`
);
console.log(
  [...tally]
    .sort(([a], [b]) => a - b)
    .map(([tries, n]) => `${tries}: ${n}`)
    .join("  ")
);
if (within(6) !== count) {
  fail("some codes took more than 6 tries");
}
console.log("All vault checks passed");
