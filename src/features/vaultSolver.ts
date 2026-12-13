import {
  Attempt,
  Code,
  codeToString,
  Digit,
  DigitStanding,
  generateGuess,
  getCandidates,
  getDigitStanding,
  Hint,
  Hints,
  Position,
} from "~/utils/vault";
import {
  BUTTON_BLUE_STYLES,
  BUTTON_GRAY_STYLES,
  BUTTON_GREEN_BACKGROUND,
  BUTTON_GREEN_BORDER,
  BUTTON_GREEN_STYLES,
  BUTTON_VAULT_BLUE_STYLES,
  BUTTON_VAULT_GRAY_STYLES,
  BUTTON_VAULT_YELLOW_STYLES,
  TEXT_WHITE,
  toCSS,
} from "~/utils/theme";
import { Feature, FeatureSetting } from "../utils/feature";
import { getCurrentPage, Page } from "~/utils/page";
import { logDiagnostic } from "~/utils/diagnostics";
import { SettingId } from "~/utils/settings";

const SETTING_VAULT_SOLVER: FeatureSetting = {
  id: SettingId.VAULT_SOLVER,
  title: "Vault: Auto Solver",
  description: "Auto-fill solution suggestions in the vault input box",
  type: "boolean",
  defaultValue: true,
};

// The game renamed the code box from #vaultcode to #vaultguess; looking only
// for the old id meant the solver found nothing and silently did nothing --
// no keypad, no suggestion. Both are tried.
const findInput = (root: HTMLElement): HTMLInputElement | null =>
  root.querySelector<HTMLInputElement>("#vaultguess, #vaultcode");

// Past guesses as the page shows them: one .row per guess, a .col-25 per
// digit whose data-type is B (blue) or Y (yellow). Read from the vault page on
// screen only -- the game keeps earlier pages in the DOM, and a document-wide
// query could read a previous vault's rows too.
const readAttempts = (root: HTMLElement): Attempt[] => {
  const attempts: Attempt[] = [];
  for (const row of root.querySelectorAll(".row")) {
    const cells = row.querySelectorAll<HTMLDivElement>(".col-25");
    if (cells.length !== 4) {
      continue;
    }
    const guess: Digit[] = [];
    const hints: Hint[] = [];
    for (const cell of cells) {
      const digit = Number(cell.textContent?.trim().slice(-1));
      if (!Number.isInteger(digit)) {
        break;
      }
      guess.push(digit as Digit);
      hints.push(
        // eslint-disable-next-line no-nested-ternary
        cell.dataset.type === "B"
          ? Hint.CORRECT
          : cell.dataset.type === "Y"
          ? Hint.CLOSE
          : Hint.NONE
      );
    }
    if (guess.length === 4) {
      attempts.push({ guess: guess as Code, hints: hints as Hints });
    }
  }
  return attempts;
};

const keyStyles = (
  digit: Digit,
  typed: string,
  candidates: Code[]
): CSSStyleDeclaration => {
  if (typed.length >= 4) {
    return BUTTON_GRAY_STYLES;
  }
  switch (getDigitStanding(candidates, typed.length as Position, digit)) {
    case DigitStanding.CERTAIN: {
      return BUTTON_VAULT_BLUE_STYLES;
    }
    case DigitStanding.POSSIBLE: {
      return BUTTON_VAULT_YELLOW_STYLES;
    }
    default: {
      return BUTTON_VAULT_GRAY_STYLES;
    }
  }
};

const renderKeyboard = (
  root: HTMLElement,
  input: HTMLInputElement,
  candidates: Code[]
): void => {
  root.querySelector(".fh-vault-keyboard")?.remove();
  const submitButton = root.querySelector<HTMLAnchorElement>(".vcbtn");
  if (!submitButton) {
    return;
  }
  const key = (digit: Digit): string => `
    <button data-input="${digit}" style="${toCSS(
    keyStyles(digit, input.value, candidates)
  )};">${digit}</button>`;
  const keyboard = document.createElement("div");
  keyboard.classList.add("fh-vault-keyboard");
  keyboard.style.display = "grid";
  keyboard.style.gridTemplateColumns = "repeat(3, 1fr)";
  keyboard.style.gap = "15px";
  keyboard.style.padding = "15px";
  keyboard.innerHTML = `
    ${([1, 2, 3, 4, 5, 6, 7, 8, 9] as Digit[])
      .map((digit) => key(digit))
      .join("")}
    <button data-input="backspace" style="${toCSS(
      input.value.length === 0 ? BUTTON_GRAY_STYLES : BUTTON_BLUE_STYLES
    )};"><i class="fa fa-fw fa-delete-left"></i></button>
    ${key(0)}
    <button data-input="submit" style="${toCSS(
      input.value.length === 4 ? BUTTON_GREEN_STYLES : BUTTON_GRAY_STYLES
    )};">Submit</button>
    <div style="grid-column: 1 / -1; text-align: center; font-size: 12px; opacity: 0.8">
      ${
        candidates.length === 1
          ? "Only one code fits — that's it."
          : `${candidates.length.toLocaleString()} codes still fit the hints`
      }
    </div>
  `;
  keyboard.addEventListener("click", (event) => {
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>(
      "button[data-input]"
    );
    const value = target?.dataset.input;
    if (!value) {
      return;
    }
    if (value === "backspace") {
      input.value = input.value.slice(0, -1);
    } else if (value === "submit") {
      if (input.value.length === 4) {
        submitButton.click();
      }
      return;
    } else if (input.value.length < 4) {
      input.value += value;
    }
    renderKeyboard(root, input, candidates);
  });
  submitButton.parentElement?.before(keyboard);
  submitButton.style.display = "none";
};

const addMagicButton = (
  root: HTMLElement,
  input: HTMLInputElement,
  guess: string
): void => {
  root.querySelector(".fh-vault-magic")?.remove();
  const magicButton = document.createElement("div");
  magicButton.classList.add("fh-vault-magic");
  magicButton.title = `Submit ${guess}`;
  Object.assign(magicButton.style, {
    position: "absolute",
    right: "20px",
    bottom: "80px",
    cursor: "pointer",
    zIndex: "999999",
    height: "60px",
    width: "60px",
    borderRadius: "100%",
    backgroundColor: BUTTON_GREEN_BACKGROUND,
    border: `2px solid ${BUTTON_GREEN_BORDER}`,
    color: TEXT_WHITE,
    display: "flex",
    justifyContent: "center",
    alignItems: "center",
  });
  magicButton.innerHTML = `<i class="fa fa-wand-sparkles fa-2x fa-fw"></i>`;
  // Submits the suggestion, and nothing else. It used to click "new vault"
  // (350 Ancient Coins) or "more tries" (50) whenever either was on the page
  // -- one tap on the wand after the last try spent premium currency without
  // a word. Buying stays the player's own click on the game's own button.
  magicButton.addEventListener("click", () => {
    const submitButton = root.querySelector<HTMLAnchorElement>(".vcbtn");
    if (!submitButton) {
      return;
    }
    input.value = guess;
    submitButton.click();
  });
  root.append(magicButton);
};

export const vaultSolver: Feature = {
  settings: [SETTING_VAULT_SOLVER],
  onPageLoad: (settings, page) => {
    if (page !== Page.VAULT || !settings[SettingId.VAULT_SOLVER]) {
      return;
    }
    const root = getCurrentPage();
    const input = root ? findInput(root) : null;
    if (!root || !input) {
      // solved, or out of tries: no code box to help with
      return;
    }
    // the keypad stands in for the phone's keyboard
    input.setAttribute("inputmode", "none");
    const attempts = readAttempts(root);
    // The full search is a few million comparisons after the first hint --
    // let the page paint before it runs.
    setTimeout(() => {
      const candidates = getCandidates(attempts);
      const guess = codeToString(generateGuess(attempts));
      logDiagnostic(
        `vault: ${attempts.length} guesses read, ${candidates.length} codes fit, suggesting ${guess}`
      );
      if (!input.value) {
        input.value = guess;
      }
      renderKeyboard(root, input, candidates);
      addMagicButton(root, input, guess);
    }, 0);
  },
};
