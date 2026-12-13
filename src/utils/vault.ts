// The Vault: a 4-digit code, 0001-9999, digits may repeat. After each guess
// every position is marked blue (right digit, right place), yellow, or grey.
//
// The yellow rule is the game's own, from its wiki, and is not Mastermind's:
// a digit that is in the code TWICE OR MORE is yellow in every wrong place it
// is guessed; a digit that is in the code ONCE is yellow in a wrong place
// unless the same guess also has it blue somewhere, in which case the wrong
// places are grey. (Code 1123: 1111 -> BBYY, 3330 -> YYYG, 3003 -> GGGB.)
//
// The solver this replaces kept a per-digit tally of possible positions and
// cleared a digit entirely on any grey -- wrong for repeated digits under
// that rule (a grey can sit next to a blue of the same digit) -- and its test
// scored hints with a simpler rule than the game's. This one keeps every code
// that is still consistent with every hint and picks the guess that leaves
// the fewest of them on average. Exact, and cheap enough to search all 9,999
// guesses once the first hint is in (a few million comparisons).

export type Digit = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
export type Code = [Digit, Digit, Digit, Digit];
export type Position = 0 | 1 | 2 | 3;
export enum Hint {
  NONE = "❌",
  CORRECT = "✅",
  CLOSE = "🟧",
}
export type Hints = [Hint, Hint, Hint, Hint];

export interface Attempt {
  guess: Code;
  hints: Hints;
}

// Every guess first: an exhaustive search over all 9,999 codes puts four
// distinct non-zero digits on top (expected 525.9 codes left, 77 outcomes);
// 0123 is a hair behind because 0000 is not a code.
const OPENER: Code = [1, 2, 3, 4];

export const ALL_CODES: readonly Code[] = (() => {
  const codes: Code[] = [];
  for (let n = 1; n <= 9999; n++) {
    codes.push(
      [...n.toString().padStart(4, "0")].map(Number) as unknown as Code
    );
  }
  return codes;
})();

export const isCorrect = (hints: Hints): boolean =>
  hints.every((h) => h === Hint.CORRECT);

export const codeToString = (code: Code): string => code.join("");

// The hints the game would show for `guess` against `code`.
export const getHints = (code: Code, guess: Code): Hints =>
  guess.map((digit, position) => {
    if (code[position] === digit) {
      return Hint.CORRECT;
    }
    let count = 0;
    let isBlueElsewhere = false;
    for (let index = 0; index < 4; index++) {
      if (code[index] === digit) {
        count++;
        if (guess[index] === digit) {
          isBlueElsewhere = true;
        }
      }
    }
    if (count >= 2 || (count === 1 && !isBlueElsewhere)) {
      return Hint.CLOSE;
    }
    return Hint.NONE;
  }) as Hints;

// The same, packed into one number (base 3) for bucketing.
const hintKey = (code: Code, guess: Code): number => {
  let key = 0;
  for (let position = 0; position < 4; position++) {
    const digit = guess[position];
    let value = 0;
    if (code[position] === digit) {
      value = 2;
    } else {
      let count = 0;
      let isBlueElsewhere = false;
      for (let index = 0; index < 4; index++) {
        if (code[index] === digit) {
          count++;
          if (guess[index] === digit) {
            isBlueElsewhere = true;
          }
        }
      }
      if (count >= 2 || (count === 1 && !isBlueElsewhere)) {
        value = 1;
      }
    }
    key = key * 3 + value;
  }
  return key;
};

const sameHints = (a: Hints, b: Hints): boolean =>
  a.every((hint, index) => hint === b[index]);

// Every code still consistent with all the attempts so far.
export const getCandidates = (attempts: Attempt[]): Code[] =>
  ALL_CODES.filter((code) =>
    attempts.every(({ guess, hints }) =>
      sameHints(getHints(code, guess), hints)
    )
  );

// Sum of squared outcome-bucket sizes: proportional to the expected number of
// candidates left after `guess`.
const spread = (guess: Code, candidates: Code[]): number => {
  const buckets = new Map<number, number>();
  for (const code of candidates) {
    const key = hintKey(code, guess);
    buckets.set(key, (buckets.get(key) ?? 0) + 1);
  }
  let total = 0;
  for (const size of buckets.values()) {
    total += size * size;
  }
  return total;
};

// The next guess. Deterministic, so the suggestion doesn't change when the
// page is redrawn. Ties go to a guess that could itself be the code, then to
// the lowest number.
export const generateGuess = (attempts: Attempt[]): Code => {
  if (attempts.length === 0) {
    return OPENER;
  }
  const candidates = getCandidates(attempts);
  if (candidates.length === 0) {
    // the hints read off the page contradict each other: fall back to
    // something legal rather than nothing
    return OPENER;
  }
  if (candidates.length <= 2) {
    return candidates[0];
  }
  const isCandidate = new Set(candidates.map((code) => codeToString(code)));
  let best = candidates[0];
  let bestScore = Number.POSITIVE_INFINITY;
  for (const guess of ALL_CODES) {
    // a candidate guess can also win outright, so it gets a hair's edge
    const score =
      spread(guess, candidates) -
      (isCandidate.has(codeToString(guess)) ? 0.5 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = guess;
    }
  }
  return best;
};

// For the keypad: how a digit at a position stands against what's left.
export enum DigitStanding {
  CERTAIN = "certain",
  POSSIBLE = "possible",
  RULED_OUT = "ruledOut",
}

export const getDigitStanding = (
  candidates: Code[],
  position: Position,
  digit: Digit
): DigitStanding => {
  let matches = 0;
  for (const code of candidates) {
    if (code[position] === digit) {
      matches++;
    }
  }
  if (matches === 0) {
    return DigitStanding.RULED_OUT;
  }
  return matches === candidates.length
    ? DigitStanding.CERTAIN
    : DigitStanding.POSSIBLE;
};
