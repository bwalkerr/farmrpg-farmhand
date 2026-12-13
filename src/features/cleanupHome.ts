import { Feature, FeatureSetting } from "../utils/feature";
import { getCardByTitle, Page } from "~/utils/page";
import { SettingId } from "~/utils/settings";

const SETTING_HIDE_PLAYERS: FeatureSetting = {
  id: SettingId.HOME_HIDE_PLAYERS,
  title: "Home: Hide players",
  description: "Hide Online, new, find players options",
  type: "boolean",
  defaultValue: false,
};

const SETTING_HIDE_THEME: FeatureSetting = {
  id: SettingId.HOME_HIDE_THEME,
  title: "Home: Hide theme switcher",
  description: "Hide theme switcher on homepage",
  type: "boolean",
  defaultValue: false,
};

const SETTING_HIDE_FOOTER: FeatureSetting = {
  id: SettingId.HOME_HIDE_FOOTER,
  title: "Home: Hide footer",
  description: "Hide footer (Privacy, CoC, T&C, Support) ",
  type: "boolean",
  defaultValue: false,
};

const SETTING_COMPRESS_SKILLS: FeatureSetting = {
  id: SettingId.HOME_COMPRESS_SKILLS,
  title: "Home: Compress Skills",
  description: "Hide Level 99 skills",
  type: "boolean",
  defaultValue: true,
};

export const cleanupHome: Feature = {
  settings: [
    SETTING_HIDE_PLAYERS,
    SETTING_HIDE_THEME,
    SETTING_HIDE_FOOTER,
    SETTING_COMPRESS_SKILLS,
  ],
  // The home page was rebuilt (asset version 1487): the players buttons, the
  // theme switcher and the support links now live in rows of a "Community &
  // Resources" accordion, each row with its own class. The old rules counted
  // section titles (the 5th and on) and <p> positions, which now hit
  // "Updates & More" and nothing at all. They also closed each block with
  // `<style>` instead of `</style>`.
  onInitialize: (settings) => {
    const home = `[data-page="${Page.HOME_PAGE}"]`;
    const rules: string[] = [];
    if (settings[SettingId.HOME_HIDE_PLAYERS]) {
      rules.push(`${home} .other-stuff-players`);
    }
    if (settings[SettingId.HOME_HIDE_THEME]) {
      rules.push(
        `${home} .other-stuff-cell:has(.golight)`,
        `${home} .other-stuff-cell:has(.godark)`
      );
    }
    if (settings[SettingId.HOME_HIDE_FOOTER]) {
      rules.push(`${home} .other-stuff-support`, `${home} .home-credits`);
    }
    if (rules.length === 0) {
      return;
    }
    document.head.insertAdjacentHTML(
      "beforeend",
      `<style>${rules.join(",\n")} { display: none !important; }</style>`
    );
  },
  onPageLoad: (settings, page) => {
    if (page !== Page.HOME_PAGE) {
      return;
    }
    if (!settings[SettingId.HOME_COMPRESS_SKILLS]) {
      return;
    }

    // get wrappers
    const skillsCard = getCardByTitle(/my skills/i);
    const skillsTitle = skillsCard?.previousElementSibling as
      | HTMLDivElement
      | undefined;
    const skillsCardInner = skillsCard?.querySelector(".card-content-inner");
    if (skillsCard && skillsTitle && skillsCardInner) {
      // new row
      const newRow = document.createElement("div");
      newRow.classList.add("row");
      newRow.style.marginBottom = "0";
      newRow.style.display = "flex";
      newRow.style.justifyContent = "space-around";
      // get all skills
      const skills = skillsCard?.querySelectorAll(".col-33");
      let x99 = 0;
      for (const skill of skills) {
        const progress = skill.querySelector("div");
        if (!progress) {
          continue;
        }
        if (progress.classList.contains("progressbar-infinite")) {
          x99++;
        } else {
          newRow.append(skill);
        }
      }
      skillsCardInner.prepend(newRow);
      newRow.nextElementSibling?.remove();
      newRow.nextElementSibling?.remove();
      skillsTitle.style.textTransform = "none";
      skillsTitle.textContent = `MY SKILLS (${x99}x99)`;
      const shinyBar = document.createElement("div");
      shinyBar.classList.add("progressbar-infinite");
      shinyBar.classList.add("color-multi");
      shinyBar.style.width = "100%";
      skillsTitle.after(shinyBar);
    }
  },
};
