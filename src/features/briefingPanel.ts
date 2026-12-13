import {
  activateSet,
  CraftworksSnapshot,
  craftworksState,
  restoreQueue,
  setQueueRunning,
} from "~/api/farmrpg/apis/craftworks";
import { addGoal, getGoalProgress, getGoals, removeGoal } from "~/utils/goals";
import { Advice, adviseOnSlots } from "~/utils/craftworks";
import { buildNeeds } from "~/utils/needAdapters";
import {
  BUTTON_ID,
  Context,
  formatAge,
  makeCard,
  makeEmpty,
  makeRow,
  makeTag,
  MAX_LISTED,
  PANEL_ID,
  plural,
  toIconUrl,
} from "./briefing/shared";
import { CachedState } from "~/utils/state";
import { Feature, FeatureSetting } from "../utils/feature";
import { gatherRecipeGraph } from "~/api/buddyfarm/recipes";
import {
  getBasicItems,
  getLocationEntries,
  itemDataState,
  locationDataState,
} from "~/api/buddyfarm/api";
import {
  getCapTrackerView,
  getLearnedMineDrops,
  onCapTrackerChange,
  refreshCapTrackerNow,
} from "./inventoryCapWarnings";
import { getCurrentPage, getTitle, Page } from "~/utils/page";
import {
  getDiagnostics,
  logDiagnostic,
  onDiagnostic,
} from "~/utils/diagnostics";
import { getFocusedScopes, setFocusedScopes } from "~/utils/focusScope";
import {
  getFrozenMastery,
  getMasterySuggestions,
  getQuestSuggestions,
  getRecommendedSet,
  getSetSuggestions,
  GoalSuggestion,
} from "~/utils/suggestions";
import { getGoalStatuses, getNearlyDone, GoalStatus } from "~/utils/focus";
import {
  getHTML,
  parseUrl,
  registerQueryInterceptor,
} from "~/api/farmrpg/utils/requests";
import {
  getPerkLog,
  getPerkStatus,
  onPerkStatusChange,
} from "~/api/farmrpg/apis/perks";
import { getQuestGoals, parseActiveQuests } from "~/api/farmrpg/apis/quests";
import { getSettingValues, SettingId } from "~/utils/settings";
import {
  imageBasename,
  matchLocationByImage,
  matchLocationName,
  parseStamina,
} from "~/utils/locationAdvice";
import { injectPanelStyles } from "./briefing/styles";
import { inventoryState } from "~/api/farmrpg/apis/inventory";
import { Lookup, renderLookup, toLookup } from "./briefing/lookup";
import {
  makeHeading,
  makeItemLink,
  makeLinkedLine,
  makeMutedText,
  SETTINGS_HREF,
} from "~/utils/gameLinks";
import { makeSearchBox } from "./briefing/search";
import { masteryState } from "~/api/farmrpg/apis/mastery";
import { onPageTransition } from "~/utils/pageTransitions";

declare const __VERSION__: string | undefined;
import { CropStatus, farmStatusState } from "~/api/farmrpg/apis/farm";
import { makeStatusStrip } from "./briefing/statusStrip";
import { orUndefined } from "~/utils/promise";
import { parseUnlimitedItems } from "~/utils/unlimited";
import { renderCapTab } from "./briefing/cap";
import { renderHereTab } from "./briefing/here";
import { renderQueuePlans } from "./briefing/queuePlan";
import { resolveNeeds } from "~/utils/needs";
import {
  TEXT_ERROR,
  TEXT_GRAY,
  TEXT_SUCCESS,
  TEXT_WARNING,
  TEXT_WHITE,
} from "~/utils/theme";

const SETTING_BRIEFING_PANEL: FeatureSetting = {
  id: SettingId.BRIEFING_PANEL,
  title: "Briefing: Floating panel",
  description: `
    A button above the bottom bar that opens your goals, the Craftworks queue,
    your open requests and where to go, from any page
  `,
  type: "boolean",
  defaultValue: true,
};

type TabId = "now" | "here" | "goals" | "craftworks" | "cap";
// `icon` is a Font Awesome 6 solid glyph; the game loads that set.
const TABS: { id: TabId; label: string; icon: string }[] = [
  // strictly what wants you this minute
  { id: "now", label: "Now", icon: "fa-bolt" },
  // the place you are standing, read against your needs -- or where to go
  { id: "here", label: "Here", icon: "fa-location-dot" },
  { id: "goals", label: "Goals", icon: "fa-flag-checkered" },
  // the queue and its saved sets, together: sets are craftworks-only and the
  // one thing you open on purpose, so they sit under the queue's alerts
  { id: "craftworks", label: "Craftworks", icon: "fa-gears" },
  // items at or near the inventory cap, and who would take them off your hands
  { id: "cap", label: "Cap", icon: "fa-box-archive" },
];

// Inline so it always draws: the game mixes Font Awesome 4 and 6 and neither
// set is guaranteed to carry a given glyph.
const ICON = `
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none"
       stroke="currentColor" stroke-width="2" stroke-linecap="round"
       stroke-linejoin="round" aria-hidden="true">
    <path d="M3 6h11M3 12h8M3 18h11" />
    <path d="M16 15l3 3 5-6" />
  </svg>`;

// How many things in each tab actually want you. The point of the rail is to
// answer "where is the work" without opening all five, so a tab with nothing
// outstanding shows no number at all rather than a zero -- a row of zeroes
// reads as noise and hides the one number that matters.
const getTabCounts = (context: Context): Partial<Record<TabId, number>> => {
  const counts: Partial<Record<TabId, number>> = {};
  const attention = summarizeAttention(
    context.advice,
    countReady(context.statuses)
  );
  if (attention.count > 0) {
    counts.now = attention.count;
  }
  // what drops where you are that you are short of; the tab is the place to
  // answer "is it worth staying"
  const dropsHere = context.here?.location.drops ?? context.mine?.drops;
  if (dropsHere) {
    const wanted = dropsHere.filter((drop) =>
      context.resolved.scopes.some((scope) =>
        scope.missing.some((entry) => entry.name === drop.name)
      )
    ).length;
    if (wanted > 0) {
      counts.here = wanted;
    }
  }
  const unfinished = context.goalProgress.filter(
    (progress) => progress.ratio < 1
  ).length;
  if (unfinished > 0) {
    counts.goals = unfinished;
  }
  // the blockers nothing in the queue produces: the only ones a trip fixes --
  // or, failing those, a saved set that matches something you want and is not
  // the one loaded (getRecommendedSet skips the active set, so anything it
  // returns is by definition a change)
  const roots = context.advice?.roots.length ?? 0;
  if (roots > 0) {
    counts.craftworks = roots;
  } else if (
    getRecommendedSet(
      getWantedNames(context),
      context.craftworks?.sets ?? [],
      context.itemNames
    )
  ) {
    counts.craftworks = 1;
  }
  // items at cap where you are (or anywhere, before this spot is learned);
  // live tracker state rather than the context, same as the button's badge
  const capView = getCapTrackerView();
  const atCapHere = (capView.here ?? capView.items).filter(
    (item) => item.isAtCap
  ).length;
  if (capView.isEnabled && atCapHere > 0) {
    counts.cap = atCapHere;
  }
  return counts;
};

// Requests you could hand in as they stand, and ones you have the materials
// for but must craft first -- counted apart so "ready" means ready.
const countReady = (
  statuses: GoalStatus[]
): { onHand: number; craftFirst: number } => ({
  onHand: statuses.filter(
    (status) => status.isReady && status.toCraft.length === 0
  ).length,
  craftFirst: statuses.filter(
    (status) => status.isReady && status.toCraft.length > 0
  ).length,
});

const summarizeAttention = (
  advice: Advice | undefined,
  ready: { onHand: number; craftFirst: number }
): { count: number; parts: string[] } => {
  const parts: string[] = [];
  if (advice && advice.dead.length > 0) {
    parts.push(`${plural(advice.dead.length, "slot")} at cap`);
  }
  if (advice && advice.ordering.length > 0) {
    parts.push(`${plural(advice.ordering.length, "slot")} out of order`);
  }
  if (ready.onHand > 0) {
    parts.push(`${plural(ready.onHand, "request")} ready to turn in`);
  }
  if (ready.craftFirst > 0) {
    parts.push(`${ready.craftFirst} to craft first`);
  }
  return {
    count:
      (advice ? advice.dead.length + advice.ordering.length : 0) +
      ready.onHand +
      ready.craftFirst,
    parts,
  };
};

// The count on the button's left shoulder. Counts what is AT cap where you are
// (or anywhere, when this location's drops aren't known yet); when nothing is
// at cap it falls back to the near-cap count in amber, and to nothing at all
// when there is nothing to say. Live: repainted on every tracker change, not
// only when the panel loads.
const setCapBadge = (): void => {
  const button = document.querySelector<HTMLElement>(`#${BUTTON_ID}`);
  if (!button) {
    return;
  }
  const existing = button.querySelector<HTMLElement>(".fh-cap-badge");
  const view = getCapTrackerView();
  const scope = view.here ?? view.items;
  const atCap = scope.filter((item) => item.isAtCap).length;
  const nearCap = scope.length - atCap;
  if (!view.isEnabled || (atCap === 0 && nearCap === 0)) {
    existing?.remove();
    return;
  }
  const badge = existing ?? document.createElement("span");
  badge.className = "fh-cap-badge";
  badge.dataset.level = atCap > 0 ? "at" : "near";
  badge.textContent = String(atCap > 0 ? atCap : nearCap);
  const where = view.here ? "here" : "in your inventory";
  badge.title =
    atCap > 0
      ? `${plural(atCap, "item")} at cap ${where}${
          nearCap > 0 ? `, ${nearCap} near` : ""
        }`
      : `${plural(nearCap, "item")} near cap ${where}`;
  if (!existing) {
    button.append(badge);
  }
};

const setBadge = (count: number, parts: string[], isStale = false): void => {
  const button = document.querySelector<HTMLElement>(`#${BUTTON_ID}`);
  if (!button) {
    return;
  }
  button.title =
    parts.length > 0
      ? `Farmhand briefing — ${parts.join(", ")}${
          isStale ? " (from the last read)" : ""
        }`
      : "Farmhand briefing";
  const existing = button.querySelector<HTMLElement>(".fh-badge");
  if (count <= 0) {
    existing?.remove();
    return;
  }
  const badge = existing ?? document.createElement("span");
  badge.className = "fh-badge";
  badge.textContent = String(count);
  if (!existing) {
    button.append(badge);
  }
};

// The quest list, kept between panel loads. It changes only when you accept,
// turn in or abandon a request, and each of those passes through the game's
// own requests, which mark it stale (see watchLiveState) -- so a reload that
// only wants fresh inventory counts no longer re-reads the quests page.
const QUESTS_TTL_MS = 5 * 60 * 1000;
// the strip's crop-timer read on open, at most this often
const FIELD_READ_MIN_MS = 3 * 60 * 1000;
let questCache:
  | { at: number; value: ReturnType<typeof parseActiveQuests> }
  | undefined;

const fetchActiveQuests = async (
  force = false
): Promise<ReturnType<typeof parseActiveQuests> | undefined> => {
  if (!force && questCache && Date.now() - questCache.at < QUESTS_TTL_MS) {
    return questCache.value;
  }
  try {
    const response = await getHTML(Page.QUESTS, new URLSearchParams());
    // eslint-disable-next-line require-atomic-updates
    questCache = { at: Date.now(), value: parseActiveQuests(response.body) };
    return questCache.value;
  } catch {
    return questCache?.value;
  }
};

// Anything that could have changed the quest list or the Craftworks queue,
// seen in the game's own traffic. `onChange` is the panel's quiet refresh.
const watchLiveState = (onChange: () => void): void => {
  const noopState = {
    get: (): Promise<undefined> => Promise.resolve(undefined),
  } as unknown as CachedState<undefined>;
  registerQueryInterceptor([
    noopState,
    {
      match: [Page.WORKER, new URLSearchParams()],
      callback: (_state, _previous, response) => {
        const [, query] = parseUrl(response.url);
        const go = query.get("go") ?? "";
        // accept / turn in / abandon a request: the go names vary, all say so
        if (/quest|request/i.test(go)) {
          questCache = undefined;
          onChange();
        }
        // add / remove / start / pause / load a set: the cw actions
        if (/cw/i.test(go)) {
          craftworksState.invalidate();
          onChange();
        }
        return Promise.resolve();
      },
    },
  ]);
  // the game drew the quests page itself -- take its list instead of asking
  registerQueryInterceptor([
    noopState,
    {
      match: [Page.QUESTS, new URLSearchParams()],
      callback: async (_state, _previous, response) => {
        const text = await response.text();
        const root = document.createElement("div");
        root.innerHTML = text;
        // no "Active Requests" heading means this was not the list page as
        // expected, and an empty parse would wipe every request off the panel
        if (getTitle(/Active Requests/, root)) {
          const value = parseActiveQuests(root);
          questCache = { at: Date.now(), value };
          onChange();
        }
      },
    },
  ]);
};

// Identify the explore or fishing spot in view, if the panel was opened on one.
//
// This lives in the panel rather than on the page itself because the panel is
// the surface that reliably renders: injecting a card into the explore page
// meant guessing at its structure, and a wrong guess fails silently.
const getHere = async (): Promise<Context["here"]> => {
  const page = getCurrentPage();
  if (!page) {
    return undefined;
  }
  // The page's own identity, not the URL. Framework7 does not always put the
  // route in the hash -- exploring shows a bare "farmrpg.com/#" -- so gating on
  // the address meant this returned before it had looked at anything, which is
  // also why it never reached a log line. `data-page` is what the page actually
  // declares itself to be.
  const route = window.location.hash || window.location.pathname;
  const identity = page.dataset.page;
  const isLocation =
    identity === Page.AREA ||
    identity === Page.FISHING ||
    /\b(?:area|fishing)\.php/.test(route);
  if (!isLocation) {
    return undefined;
  }
  const locations = await getLocationEntries();
  const title = getNavbarTitle();
  const header = page.querySelector<HTMLImageElement>(
    "img[src*='/img/items/']"
  );
  const name =
    matchLocationName(
      title,
      locations.map((entry) => entry.name)
    ) ??
    (header
      ? matchLocationByImage(header.getAttribute("src") ?? "", locations)
      : undefined);
  if (!name) {
    console.debug("[Farmhand] could not identify this location", {
      image: header?.getAttribute("src"),
      known: locations.length,
      title,
    });
    return undefined;
  }
  let location = await orUndefined(locationDataState.get({ query: name }));
  // entries cached before drop tables (or the per-hit figures and icons that
  // came later) existed lack them, and that cache lives a week
  if (location && (!location.drops || location.silverPerHit === undefined)) {
    location = await orUndefined(
      locationDataState.get({ query: name, ignoreCache: true })
    );
  }
  if (!location?.drops?.length) {
    console.debug("[Farmhand] no drop table for", name, location);
    return undefined;
  }
  const staminaText = page.querySelector("#stamina")?.textContent ?? "";
  return {
    image: locations.find((entry) => entry.name === name)?.image,
    location,
    stamina:
      Number(staminaText.replaceAll(",", "").trim()) ||
      parseStamina(page.textContent ?? ""),
  };
};

// The title the game prints in the navbar for the page in view -- its own
// text node, not the buttons that share the bar.
const getNavbarTitle = (): string => {
  const centre = document.querySelector(".navbar-on-center .center");
  return (
    [...(centre?.childNodes ?? [])]
      .find((node) => node.nodeType === Node.TEXT_NODE)
      ?.textContent?.trim() ??
    centre?.textContent?.trim() ??
    ""
  );
};

// Identify the mine in view, if the panel was opened on a dig board.
//
// Kept apart from getHere because no site has a mine's drop table -- buddy.farm
// lists Mossrock Mine with an empty one -- so there is nothing to look up. The
// cap tracker learns a mine's drops off the board as they are found, and that
// list is what the Here tab draws a mine from: names and icons from the item
// index, ids (for links) from the per-item pages, both cached for a week.
const getMine = async (): Promise<Context["mine"]> => {
  const learned = getLearnedMineDrops();
  if (!learned) {
    return undefined;
  }
  const page = getCurrentPage();
  const [items, locations] = await Promise.all([
    orUndefined(getBasicItems()),
    orUndefined(getLocationEntries()),
  ]);
  const byBasename = new Map(
    (items ?? []).map((item) => [imageBasename(item.image), item])
  );
  const drops = await Promise.all(
    learned.basenames.map(async (basename) => {
      const item = byBasename.get(basename.toLowerCase());
      if (!item) {
        // an icon the index does not know: show it by its file name rather
        // than drop it, so a new item is not silently missing from the board
        return { image: `/img/items/${basename}`, name: basename };
      }
      const detail = await orUndefined(itemDataState.get({ query: item.name }));
      return { id: detail?.id, image: item.image, name: item.name };
    })
  );
  const title = getNavbarTitle();
  const name =
    matchLocationName(
      title,
      (locations ?? []).map((entry) => entry.name)
    ) ??
    (title || "Mine");
  const staminaText = page?.querySelector("#stamina")?.textContent ?? "";
  return {
    drops,
    image: (locations ?? []).find((entry) => entry.name === name)?.image,
    key: learned.key,
    name,
    stamina:
      Number(staminaText.replaceAll(",", "").trim()) ||
      parseStamina(page?.textContent ?? ""),
  };
};

// Everything the three tabs need, gathered once. Switching tabs re-renders from
// this rather than re-fetching, so only the refresh control costs requests.
const loadContext = async (force: boolean): Promise<Context> => {
  const settings = await getSettingValues();
  const unlimited = parseUnlimitedItems(
    String(settings[SettingId.UNLIMITED_ITEMS] ?? "")
  );
  const [snapshot, craftworks, quests, goals, mastery, basicItems] =
    await Promise.all([
      orUndefined(inventoryState.get({ ignoreCache: force })),
      orUndefined(craftworksState.get({ ignoreCache: force })),
      fetchActiveQuests(force),
      getGoals(),
      orUndefined(masteryState.get({ ignoreCache: force })),
      orUndefined(getBasicItems()),
    ]);
  const inventory = snapshot?.quantities ?? {};
  const cap = snapshot?.cap;
  const advice = craftworks
    ? adviseOnSlots(craftworks.slots, cap, unlimited)
    : undefined;
  const questGoals = quests ? await getQuestGoals(quests) : undefined;
  const graph = await gatherRecipeGraph([
    ...(questGoals?.goals ?? []).flatMap((goal) =>
      goal.needs.map((need) => need.name)
    ),
    ...(advice?.roots.map((root) => root.name) ?? []),
    ...goals.map((goal) => goal.name),
  ]);
  return {
    advice,
    cap,
    craftworks,
    here: await getHere(),
    mine: await getMine(),
    goalProgress: goals.map((goal) =>
      getGoalProgress(graph, goal, inventory, unlimited, mastery?.entries ?? [])
    ),
    goals,
    graph,
    inventory,
    itemNames: (basicItems ?? []).map((item) => item.name),
    mastery: mastery?.entries ?? [],
    questGoals,
    resolved: resolveNeeds(
      graph,
      buildNeeds({
        craftworksRoots: advice?.roots ?? [],
        questGoals: questGoals?.goals ?? [],
        trackedGoals: goals,
      }),
      inventory,
      unlimited,
      mastery?.entries ?? []
    ),
    statuses: getGoalStatuses(
      graph,
      questGoals?.goals ?? [],
      inventory,
      unlimited
    ),
    unlimited,
  };
};

// The item names the backlog wants, for matching Craftworks set names against.
// Everything outstanding, not only what was tracked by hand: a set that makes
// an intermediate a request needs is worth offering too.
const getWantedNames = (context: Context): string[] => {
  const names = new Set<string>();
  for (const status of context.resolved.statuses) {
    if (status.need.kind === "item" && !status.isReady) {
      names.add(status.need.item);
    }
  }
  for (const entry of context.resolved.missing) {
    names.add(entry.name);
  }
  return [...names];
};

// The game's item page for a name the recipe graph knows, and its icon.
const itemRef = (
  context: Context,
  name: string
): { href?: string; icon?: string } => {
  const node = context.graph.nodes.get(name);
  return {
    href: node?.id ? `item.php?id=${node.id}` : undefined,
    icon: toIconUrl(node?.image),
  };
};

// "+N more" as the last row of a card, for a list cut at MAX_LISTED.
const appendMoreRow = (body: HTMLElement, total: number): void => {
  if (total > MAX_LISTED) {
    body.append(makeRow(`+${total - MAX_LISTED} more`, { tone: "muted" }));
  }
};

// logged once per change, not on every redraw of the tab
let lastUnmatched = "";

const renderNow = (
  body: HTMLElement,
  context: Context,
  focused: ReadonlySet<string>
): void => {
  const { advice, questGoals, resolved, statuses } = context;
  const focusedScopes = resolved.scopes.filter((scope) =>
    focused.has(scope.rootId)
  );
  // Scope ids are `kind:label`, and the legacy statuses this tab still reads
  // are keyed by that same label, so this is how focus reaches them without
  // moving the whole tab onto `resolved` in one go.
  const focusedLabels = new Set(focusedScopes.map((scope) => scope.label));
  // Focus decides what survives the cut to MAX_LISTED rather than hiding
  // anything: the alert sections are the things you must not miss, focused or
  // not, so they SORT rather than filter.
  const byFocus = (a: GoalStatus, b: GoalStatus): number =>
    Number(focusedLabels.has(b.goal.label)) -
    Number(focusedLabels.has(a.goal.label));
  // On hand vs. craftable: both have nothing missing, but only the first can
  // be handed in as it stands.
  const ready = statuses
    .filter((status) => status.isReady && status.toCraft.length === 0)
    .sort(byFocus);
  const craftFirst = statuses
    .filter((status) => status.isReady && status.toCraft.length > 0)
    .sort(byFocus);
  const nearlyDone = getNearlyDone(statuses).sort(byFocus);
  const focusTag = (label: string): Node[] =>
    focusedLabels.has(label) ? [makeTag("focused", "accent")] : [];

  if (ready.length > 0) {
    const { card, body: list } = makeCard("Ready to turn in", {
      aside: plural(ready.length, "request"),
      tone: "ok",
    });
    for (const status of ready.slice(0, MAX_LISTED)) {
      list.append(
        makeRow(status.goal.label, {
          href: status.goal.href,
          aside: ["turn in ›"],
          tags: focusTag(status.goal.label),
          tone: "ok",
        })
      );
    }
    appendMoreRow(list, ready.length);
    body.append(card);
  }
  if (craftFirst.length > 0) {
    const { card, body: list } = makeCard("Craft, then turn in", {
      aside: plural(craftFirst.length, "request"),
      tone: "accent",
    });
    for (const status of craftFirst.slice(0, MAX_LISTED)) {
      list.append(
        makeRow(status.goal.label, {
          href: status.goal.href,
          sub: [
            `${plural(
              status.toCraft.length,
              "craft"
            )}, then turn in — you have the materials`,
          ],
          aside: ["quest ›"],
          tags: focusTag(status.goal.label),
          tone: "accent",
        })
      );
      // in craft order; each opens the item page, where the game's own
      // Craft button is
      for (const [index, step] of status.toCraft.entries()) {
        const item = itemRef(context, step.name);
        const row = makeRow(`${index + 1}. Craft ${step.name}`, {
          href: item.href,
          icon: item.icon,
          aside: [`×${step.quantity.toLocaleString()} · craft ›`],
        });
        row.classList.add("fh-row-step");
        list.append(row);
      }
    }
    appendMoreRow(list, craftFirst.length);
    body.append(card);
  }
  if (nearlyDone.length > 0) {
    const { card, body: list } = makeCard("One item away", {
      aside: plural(nearlyDone.length, "request"),
      tone: "warn",
    });
    for (const status of nearlyDone.slice(0, MAX_LISTED)) {
      const [only] = status.missing;
      const item = itemRef(context, only.name);
      list.append(
        makeRow(status.goal.label, {
          href: status.goal.href,
          icon: item.icon,
          sub: [`short ${only.name}`],
          aside: [`×${only.quantity.toLocaleString()}`],
          tags: focusTag(status.goal.label),
          tone: "warn",
        })
      );
    }
    appendMoreRow(list, nearlyDone.length);
    body.append(card);
  }
  if (advice && advice.dead.length + advice.ordering.length > 0) {
    const { card, body: list } = makeCard("Craftworks needs a hand", {
      aside: plural(advice.dead.length + advice.ordering.length, "slot"),
      tone: "err",
    });
    for (const slot of advice.dead.slice(0, MAX_LISTED)) {
      const item = itemRef(context, slot.name);
      list.append(
        makeRow(slot.name, {
          href: Number(slot.id) ? `item.php?id=${slot.id}` : item.href,
          icon: item.icon,
          sub: ["at cap — this slot's output is thrown away"],
          aside: [`#${slot.position}`],
          tone: "err",
        })
      );
    }
    appendMoreRow(list, advice.dead.length);
    for (const { producer, slot } of advice.ordering) {
      list.append(
        makeRow(`Move ${producer.name} above ${slot.name}`, {
          icon: itemRef(context, producer.name).icon,
          sub: [`#${producer.position} makes what #${slot.position} uses`],
          tone: "warn",
        })
      );
    }
    body.append(card);
  }

  if (body.childNodes.length === 0) {
    const clear = makeEmpty("All clear — nothing needs you right now.");
    clear.dataset.tone = "ok";
    body.append(clear);
  }
  // Quests buddy.farm has no page for can't be checked against the inventory.
  // That is a note for the log, not a line in the tab: it read as an error.
  const unmatched = (questGoals?.unmatched ?? []).join(", ");
  if (unmatched && unmatched !== lastUnmatched) {
    logDiagnostic(`briefing: not on buddy.farm: ${unmatched}`);
  }
  lastUnmatched = unmatched;
};

// The whole-undertaking view: one row per thing you are working toward, with
// its own roll-up rather than a flat list of items. This is what the scope axis
// in needs.ts is for -- a quest's items share a pool, so "3 of 5 ready" and the
// shortfall below it are the real figures for finishing it, not the sum of five
// independent questions.
//
// Non-focused rows are dimmed rather than hidden. The panel's job is stopping
// you from missing things, and a quest that vanished because you focused
// another one is exactly the sort of thing you would miss.
const makeProgressBar = (ratio: number, tone: "ok" | "warn"): HTMLElement => {
  const bar = document.createElement("div");
  bar.className = "fh-bar";
  bar.dataset.tone = tone;
  const fill = document.createElement("div");
  fill.style.width = `${Math.round(Math.min(1, ratio) * 100)}%`;
  bar.append(fill);
  return bar;
};

const renderUndertakings = (
  body: HTMLElement,
  context: Context,
  focused: ReadonlySet<string>,
  onFocus: (scopeId: string) => void
): void => {
  const { resolved } = context;
  // single-item scopes are tracked goals, which have their own card below --
  // this one is for things made of several parts
  const scopes = resolved.scopes.filter((scope) => {
    const items = scope.needs.filter((status) => status.need.kind === "item");
    return items.length > 1;
  });
  if (scopes.length === 0) {
    return;
  }
  const done = scopes.filter((scope) => scope.isReady).length;
  const { card, body: list } = makeCard("Undertakings", {
    aside: `${done}/${scopes.length} ready`,
  });

  // Every focused scope floats above the rest, then progress order within each
  // group -- with several focused at once, "closest to done" is still the order
  // you want to work them in.
  const ordered = [...scopes].sort(
    (a, b) =>
      Number(focused.has(b.rootId)) - Number(focused.has(a.rootId)) ||
      b.ratio - a.ratio
  );

  for (const scope of ordered) {
    const isFocused = focused.has(scope.rootId);
    const items = scope.needs.filter((status) => status.need.kind === "item");
    const ready = items.filter((status) => status.isReady).length;
    const shortfall = scope.missing
      .slice(0, 3)
      .map((entry) => `${entry.name} ×${entry.quantity.toLocaleString()}`)
      .join(", ");
    const more =
      scope.missing.length > 3 ? `, +${scope.missing.length - 3} more` : "";

    // Toggling rather than replacing is the whole of multi-focus at this end:
    // pressing focus on a second undertaking adds it instead of dropping the
    // first, which is how two things sharing a material get worked together.
    const focus = makeTag(
      isFocused ? "★ focused" : "☆ focus",
      isFocused ? "accent" : "muted"
    );
    focus.classList.add("fh-tag-button");
    focus.title = isFocused
      ? `Stop focusing ${scope.label}`
      : `Focus ${scope.label}: its needs sort first everywhere in the panel`;
    focus.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onFocus(scope.rootId);
    });

    let tone: "ok" | "accent" | undefined;
    if (scope.isReady) {
      tone = "ok";
    } else if (isFocused) {
      tone = "accent";
    }
    const row = makeRow(scope.label, {
      sub: [
        `${ready}/${items.length} ready`,
        shortfall ? ` — short ${shortfall}${more}` : "",
      ],
      aside: [focus],
      tone,
    });
    // Non-focused rows are dimmed rather than hidden: a quest that vanished
    // because you focused another one is exactly what you would miss.
    if (focused.size > 0 && !isFocused) {
      row.classList.add("fh-dim");
    }
    row
      .querySelector(".fh-row-main")
      ?.append(makeProgressBar(scope.ratio, scope.isReady ? "ok" : "warn"));
    list.append(row);
  }
  body.append(card);
};

const renderGoals = (
  body: HTMLElement,
  context: Context,
  rerender: () => void,
  focused: ReadonlySet<string>,
  onFocus: (scopeId: string) => void
): void => {
  const { goalProgress } = context;
  renderUndertakings(body, context, focused, onFocus);

  // Tracked goals are the items you chose to chase -- not the undertakings
  // above. The empty line used to sit under a full list of undertakings and
  // say "No goals yet", which read as the panel contradicting itself.
  const { card, body: list } = makeCard("Tracked goals", {
    aside:
      goalProgress.length > 0
        ? `${goalProgress.filter((progress) => progress.ratio >= 1).length}/${
            goalProgress.length
          } done`
        : undefined,
  });
  if (goalProgress.length === 0) {
    list.append(
      makeEmpty(
        "None tracked yet — add one from the suggestions below, or use “Track as goal” on any item page."
      )
    );
  }
  for (const progress of goalProgress) {
    const { canMakeNow, goal, have, missing, ratio } = progress;
    const item = itemRef(context, goal.name);
    const remove = makeTag("✕", "muted");
    remove.classList.add("fh-tag-button");
    remove.title = `Stop tracking ${goal.name}`;
    remove.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      await removeGoal(goal.name);
      rerender();
    });
    const isDone = ratio >= 1;
    const detail = isDone
      ? `ready — ${have.toLocaleString()} on hand${
          canMakeNow > 0 ? `, ${canMakeNow} craftable` : ""
        }`
      : `${have.toLocaleString()}/${goal.quantity.toLocaleString()} · ${canMakeNow} craftable now`;
    const short = missing
      .slice(0, 4)
      .map((entry) => `${entry.name} ×${entry.quantity.toLocaleString()}`)
      .join(", ");
    const row = makeRow(goal.name, {
      href: item.href,
      icon: item.icon,
      sub: [detail, short ? ` — short ${short}` : ""],
      aside: [remove],
      tone: isDone ? "ok" : undefined,
    });
    row
      .querySelector(".fh-row-main")
      ?.append(makeProgressBar(ratio, isDone ? "ok" : "warn"));
    list.append(row);
  }
  body.append(card);

  renderSuggestions(body, context, rerender);
};

// Suggestions are offered, never auto-adopted. Mastery alone would add hundreds
// of entries and the tab would stop being a place to look for what matters, so
// the player promotes the few they actually intend to chase.
type SuggestionFilter = "all" | "set" | "mastery" | "quest";

// Panel-scoped, not persisted: a filter is a way to read the list right now,
// not a preference worth carrying between sessions.
let suggestionFilter: SuggestionFilter = "all";

const FILTER_LABELS: { id: SuggestionFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "set", label: "Sets" },
  { id: "mastery", label: "Mastery" },
  { id: "quest", label: "Requests" },
];

// Suggestions are offered, never auto-adopted. Mastery alone would add hundreds
// of entries and the tab would stop being a place to look for what matters, so
// the player promotes the few they actually intend to chase.
//
// Unfiltered, each source contributes a few so no one of them crowds the others
// out. Picking a category then shows far more of it — filtering is for reading
// deeper into one source, not only for hiding the rest.
const PER_SOURCE_UNFILTERED = 3;
const PER_SOURCE_FILTERED = 10;

const renderSuggestions = (
  body: HTMLElement,
  context: Context,
  rerender: () => void
): void => {
  const {
    cap,
    craftworks,
    goals,
    graph,
    inventory,
    itemNames,
    mastery,
    questGoals,
  } = context;
  const bySource: Record<Exclude<SuggestionFilter, "all">, GoalSuggestion[]> = {
    mastery: getMasterySuggestions(
      mastery,
      inventory,
      cap,
      goals,
      PER_SOURCE_FILTERED
    ),
    quest: getQuestSuggestions(
      questGoals?.goals ?? [],
      inventory,
      goals,
      PER_SOURCE_FILTERED
    ),
    set: getSetSuggestions(
      craftworks?.sets ?? [],
      itemNames,
      goals,
      inventory,
      PER_SOURCE_FILTERED
    ),
  };
  const total =
    bySource.set.length + bySource.mastery.length + bySource.quest.length;
  if (total === 0) {
    return;
  }

  body.append(makeHeading("Suggested"));
  const chips = document.createElement("div");
  chips.className = "fh-chips";
  const list = document.createElement("div");
  body.append(chips, list);

  const drawList = (): void => {
    list.textContent = "";
    const shown =
      suggestionFilter === "all"
        ? [
            // saved sets first: goals the player has already been keeping
            ...bySource.set.slice(0, PER_SOURCE_UNFILTERED),
            ...bySource.mastery.slice(0, PER_SOURCE_UNFILTERED),
            ...bySource.quest.slice(0, PER_SOURCE_UNFILTERED),
          ]
        : bySource[suggestionFilter];
    for (const chip of chips.children) {
      (chip as HTMLElement).dataset.active = String(
        (chip as HTMLElement).dataset.filter === suggestionFilter
      );
    }
    for (const suggestion of shown) {
      const row = document.createElement("div");
      row.className = "fh-goal-top";
      row.style.marginBottom = "4px";
      const text = makeLinkedLine(
        suggestion.isFrozen ? TEXT_ERROR : TEXT_GRAY,
        [
          makeItemLink(
            suggestion.name,
            suggestion.id ?? graph.nodes.get(suggestion.name)?.id,
            suggestion.isFrozen ? TEXT_ERROR : TEXT_WHITE
          ),
          ` ${suggestion.quantity.toLocaleString()} more — ${
            suggestion.reason
          }`,
        ]
      );
      text.style.marginBottom = "0";
      const add = document.createElement("span");
      add.className = "fh-goal-remove";
      add.style.color = TEXT_SUCCESS;
      add.textContent = "+";
      add.title = `Track ${suggestion.name}`;
      add.addEventListener("click", async (event) => {
        event.stopPropagation();
        await addGoal(
          suggestion.name,
          suggestion.quantity,
          suggestion.source === "mastery" ? "mastery" : undefined
        );
        rerender();
      });
      row.append(text, add);
      list.append(row);
    }
  };

  const select = (filter: SuggestionFilter): void => {
    suggestionFilter = filter;
    drawList();
  };
  for (const entry of FILTER_LABELS) {
    const count = entry.id === "all" ? total : bySource[entry.id].length;
    // a category with nothing in it is not worth a chip
    if (count === 0) {
      continue;
    }
    const chip = document.createElement("span");
    chip.className = "fh-chip";
    chip.dataset.filter = entry.id;
    chip.textContent = `${entry.label} ${count}`;
    chip.addEventListener("click", (event) => {
      event.stopPropagation();
      select(entry.id);
    });
    chips.append(chip);
  }
  // a filter left over from a previous draw may no longer have any entries
  if (suggestionFilter !== "all" && bySource[suggestionFilter].length === 0) {
    suggestionFilter = "all";
  }
  drawList();
};

// Start/stop for the whole queue. Both calls are reversible and take no
// parameters, so unlike loading a set this needs no confirmation.
const makeQueueToggle = (
  craftworks: CraftworksSnapshot,
  reload: () => void
): HTMLAnchorElement => {
  const running = craftworks.slots.filter((slot) => !slot.isPaused).length;
  const isRunning = running > 0;
  const toggle = document.createElement("a");
  toggle.href = "#";
  toggle.style.fontSize = "11px";
  toggle.style.whiteSpace = "nowrap";
  toggle.style.textDecoration = "underline";
  toggle.style.color = isRunning ? TEXT_WARNING : TEXT_SUCCESS;
  toggle.textContent = isRunning ? "pause all" : "start all";
  toggle.addEventListener("click", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    toggle.textContent = isRunning ? "pausing…" : "starting…";
    toggle.style.color = TEXT_GRAY;
    const ok = await setQueueRunning(!isRunning);
    if (!ok) {
      toggle.textContent = "failed — try again";
      toggle.style.color = TEXT_ERROR;
      return;
    }
    reload();
  });
  return toggle;
};

const renderCraftworks = (
  body: HTMLElement,
  context: Context,
  reload: () => void,
  focused: ReadonlySet<string>
): void => {
  const { advice, cap, craftworks, inventory, mastery, resolved } = context;
  if (!advice || !craftworks) {
    body.append(makeEmpty("Could not read the Craftworks queue."));
    return;
  }
  const maxSlots = craftworks.maxSlots ?? craftworks.slots.length;
  const free = maxSlots - craftworks.slots.length;
  const aside = document.createElement("span");
  aside.style.display = "inline-flex";
  aside.style.gap = "10px";
  aside.append(
    `${advice.working.length}/${craftworks.slots.length} crafting${
      free > 0 ? ` · ${free} free` : ""
    }`,
    makeQueueToggle(craftworks, reload)
  );
  let queueTone: "err" | "warn" | undefined;
  if (advice.dead.length > 0) {
    queueTone = "err";
  } else if (advice.working.length === 0 && craftworks.slots.length > 0) {
    queueTone = "warn";
  }
  const { card: queueCard, body: queue } = makeCard("Queue", {
    aside,
    tone: queueTone,
  });
  if (craftworks.slots.length === 0) {
    queue.append(makeEmpty("Nothing queued."));
  }
  for (const slot of craftworks.slots) {
    const isDead = advice.dead.includes(slot);
    const isStalled = slot.blockedOn.length > 0 && !isDead;
    let state = "crafting";
    let tone: "ok" | "warn" | "err" | "muted" = "ok";
    if (isDead) {
      state = "at cap — output thrown away";
      tone = "err";
    } else if (slot.isPaused) {
      state = "paused";
      tone = "muted";
    } else if (isStalled) {
      state = `out of ${slot.blockedOn.map((entry) => entry.name).join(", ")}`;
      tone = "warn";
    }
    const item = itemRef(context, slot.name);
    queue.append(
      makeRow(slot.name, {
        href: Number(slot.id) ? `item.php?id=${slot.id}` : item.href,
        icon: item.icon,
        sub: [state],
        aside: [`#${slot.position}`],
        tone,
      })
    );
  }
  const active = (craftworks.sets ?? []).find((set) => set.isActive);
  if (active) {
    queue.append(
      makeRow(`Set: ${active.name}`, { sub: ["loaded"], tone: "muted" })
    );
  }
  if (advice.supplied.length > 0) {
    queue.append(
      makeRow("Auto-bought, ignore", {
        sub: [advice.supplied.map((entry) => entry.name).join(", ")],
        tone: "muted",
      })
    );
  }
  body.append(queueCard);
  renderSetLoader(body, context, reload);

  const frozen = getFrozenMastery(mastery, inventory, cap);
  if (frozen.length > 0) {
    const { card, body: list } = makeCard("Mastery frozen at cap", {
      aside: "sell or use to resume",
      tone: "err",
    });
    for (const entry of frozen.slice(0, MAX_LISTED)) {
      list.append(
        makeRow(entry.name, {
          href: entry.id ? `item.php?id=${entry.id}` : undefined,
          icon: itemRef(context, entry.name).icon,
          sub: [
            `${entry.remaining.toLocaleString()} more to go, but at cap none of it counts`,
          ],
          aside: [
            `${entry.value.toLocaleString()} / ${entry.required.toLocaleString()}`,
          ],
          tone: "err",
        })
      );
    }
    appendMoreRow(list, frozen.length);
    body.append(card);
  }

  // The queue the panel would build for what you are doing -- focused
  // undertakings, and the slice of that fed by the spot you are standing at --
  // each row marked queued / not queued against the live slots, and saveable
  // as a set in one press.
  renderQueuePlans(body, context, focused, reload, (set, onFailure) =>
    makeSetLoadControl(set, context, reload, onFailure)
  );
  // only when there is genuinely nothing to aim at -- the plan costs open
  // requests and stalled slots too, not tracked goals alone
  if (resolved.scopes.length === 0) {
    body.append(
      makeEmpty("Track a goal to get a queue plan aimed at something.")
    );
  }
};

// Loading a set is destructive: it clears the queue first. So it takes two
// presses -- the second states exactly how many items it will clear -- and on
// failure it offers to put the old queue back, which the game's own button
// cannot do because it never knew what was there.
const makeSetLoadControl = (
  set: { id: string; name: string },
  context: Context,
  reload: () => void,
  onFailure: (node: Node) => void
): HTMLAnchorElement => {
  const slots = context.craftworks?.slots ?? [];
  const action = document.createElement("a");
  action.href = "#";
  action.style.color = TEXT_SUCCESS;
  action.style.fontSize = "12px";
  action.style.textDecoration = "underline";
  action.textContent = "load";
  let armed = false;
  action.addEventListener("click", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!armed) {
      armed = true;
      action.dataset.armed = "true";
      action.textContent = `confirm — clears ${slots.length} item${
        slots.length === 1 ? "" : "s"
      }`;
      action.style.color = TEXT_WARNING;
      return;
    }
    action.textContent = "loading…";
    action.style.color = TEXT_GRAY;
    // a set you just chose should start working immediately
    const result = await activateSet(set.id, slots, true);
    if (result.ok) {
      reload();
      return;
    }
    onFailure(makeMutedText(` ${result.message}`));
    action.textContent = "put the old queue back";
    action.style.color = TEXT_ERROR;
    action.addEventListener(
      "click",
      async (undoEvent) => {
        undoEvent.preventDefault();
        undoEvent.stopPropagation();
        action.textContent = "restoring…";
        const restored = await restoreQueue(result.previous);
        action.textContent = `restored ${restored} of ${result.previous.length}`;
        reload();
      },
      { once: true }
    );
  });
  return action;
};

const renderSetLoader = (
  body: HTMLElement,
  context: Context,
  reload: () => void
): void => {
  const { craftworks, itemNames } = context;
  if (!craftworks) {
    return;
  }
  const recommended = getRecommendedSet(
    getWantedNames(context),
    craftworks.sets ?? [],
    itemNames
  );
  if (!recommended) {
    return;
  }
  const { card, body: list } = makeCard("Suggested set", { tone: "ok" });
  const row = makeRow(recommended.name, {
    sub: [`matches your ${recommended.goalName} goal`],
    tone: "ok",
  });
  row
    .querySelector(".fh-row-aside")
    ?.append(
      makeSetLoadControl(recommended, context, reload, (node) =>
        row.querySelector(".fh-row-sub")?.append(node)
      )
    );
  list.append(row);
  body.append(card);
};

// Every saved set, loadable in place. The recommendation alone was too easy to
// miss: it only appears when a tracked goal happens to share a name with a set,
// so a queue of location loadouts showed nothing at all.
const renderSets = (
  body: HTMLElement,
  context: Context,
  reload: () => void
): void => {
  const { craftworks, itemNames } = context;
  const sets = craftworks?.sets ?? [];
  // Having no sets and never having read the page are different problems with
  // different fixes, and this tab holds nothing else now, so saying "none
  // found" for both sent you looking for sets you had already saved.
  if (!craftworks) {
    body.append(
      makeEmpty(
        "Haven't read the Craftworks page yet — open it once and refresh."
      )
    );
    return;
  }
  if (sets.length === 0) {
    body.append(
      makeEmpty(
        "No saved sets. Save one on the Craftworks page and it can be loaded from here."
      )
    );
    return;
  }
  const recommended = getRecommendedSet(
    getWantedNames(context),
    sets,
    itemNames
  );
  const { card, body: list } = makeCard("Saved sets", {
    aside: plural(sets.length, "set"),
  });
  for (const set of sets) {
    const isRecommended = recommended?.id === set.id;
    let sub = "";
    let tone: "ok" | "accent" | undefined;
    if (set.isActive) {
      sub = "loaded";
      tone = "accent";
    } else if (isRecommended) {
      sub = `matches your ${recommended?.goalName} goal`;
      tone = "ok";
    }
    const row = makeRow(set.name, { sub: sub ? [sub] : undefined, tone });
    // reloading the set already in place would re-run a destructive activation
    // for no change
    if (!set.isActive) {
      row
        .querySelector(".fh-row-aside")
        ?.append(
          makeSetLoadControl(set, context, reload, (node) =>
            row.querySelector(".fh-row-main")?.append(node)
          )
        );
    }
    list.append(row);
  }
  body.append(card);
};

// One button and one panel for the whole session, hung off document.body.
//
// Framework7 keeps the page you came from in the DOM, so anything appended
// inside a page element gets duplicated as you navigate and the retained copy's
// listeners point at a detached tree — which is exactly how the first attempt
// at this ended up drawn twice with only one of them responding. Living on the
// body sidesteps page swaps entirely, and the same trick keeps the cap tracker
// single.
const makeLoadingLine = (): HTMLElement => {
  const line = makeLinkedLine(TEXT_GRAY, ["Reading buddy.farm…"]);
  line.className = "fh-loading";
  return line;
};

const ensurePanel = (): void => {
  if (document.querySelector(`#${BUTTON_ID}`)) {
    return;
  }
  injectPanelStyles();

  const button = document.createElement("div");
  button.id = BUTTON_ID;
  button.title = "Farmhand briefing";
  button.innerHTML = ICON;

  const panel = document.createElement("div");
  panel.id = PANEL_ID;

  const head = document.createElement("div");
  head.className = "fh-briefing-head";
  const heading = document.createElement("div");
  heading.style.alignItems = "center";
  heading.style.display = "flex";
  heading.style.gap = "6px";
  // Which perk set the manager believes is on, in the same shape as the marker
  // in the stats bar. On a phone that bar has no room for it and there is no
  // console either, so without this there is no way to tell whether switching
  // is working at all.
  const perkDot = document.createElement("span");
  perkDot.style.borderRadius = "50%";
  perkDot.style.flexShrink = "0";
  perkDot.style.height = "8px";
  perkDot.style.width = "8px";
  const perkLabel = document.createElement("span");
  perkLabel.style.fontSize = "11px";
  perkLabel.style.whiteSpace = "nowrap";
  // The chip is the whole indicator, and it opens the note below. The note is
  // the only account of what the manager did -- which page it recognised and
  // whether the switch landed -- and it used to live in a tooltip, which a
  // phone never shows and which is where perk switching is hardest to trust.
  const perkChip = document.createElement("div");
  perkChip.className = "fh-perk-chip";
  perkChip.dataset.on = "false";
  perkChip.append(perkDot, perkLabel);
  const perkNote = document.createElement("div");
  perkNote.className = "fh-perk-note";
  perkNote.dataset.on = "false";
  const perkNoteText = document.createElement("div");
  perkNote.append(perkNoteText);
  const perkLogElement = document.createElement("div");
  perkLogElement.className = "fh-perk-log";
  // The script's own start-up and dispatch log, below the perk log, with the
  // running version on top. Together they are the only account a phone can
  // give of what the script did (see utils/diagnostics.ts).
  const diagnosticsHeading = document.createElement("div");
  diagnosticsHeading.className = "fh-perk-log-heading";
  diagnosticsHeading.textContent = `Farmhand ${__VERSION__ ?? "?"} log`;
  const diagnosticsElement = document.createElement("div");
  diagnosticsElement.className = "fh-perk-log";
  perkNote.append(perkLogElement, diagnosticsHeading, diagnosticsElement);
  const paintLog = (
    element: HTMLElement,
    entries: readonly { at: number; text: string }[]
  ): void => {
    element.replaceChildren();
    for (const entry of entries) {
      const time = document.createElement("span");
      time.className = "fh-perk-log-time";
      time.textContent = new Date(entry.at).toLocaleTimeString(undefined, {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
      const text = document.createElement("span");
      text.textContent = entry.text;
      element.append(time, text);
    }
    // newest entry last, so that is where the eye should land
    element.scrollTop = element.scrollHeight;
  };
  const paintPerkLog = (): void => {
    paintLog(perkLogElement, getPerkLog());
    paintLog(diagnosticsElement, getDiagnostics());
  };
  const paintPerk = (): void => {
    const status = getPerkStatus();
    let colour = TEXT_GRAY;
    if (status.isConfirmed) {
      colour = TEXT_SUCCESS;
    } else if (status.isPending) {
      colour = TEXT_WARNING;
    }
    perkDot.style.backgroundColor = colour;
    perkLabel.style.color = colour;
    perkLabel.textContent = status.name ?? "no set";
    perkChip.title = status.note
      ? `Perks: ${status.name ?? "none"} — ${status.note}`
      : `Perks: ${status.name ?? "none"}`;
    // No note at all is itself the diagnostic: every path through the manager
    // sets one, so a blank note means it has not run on this page at all.
    perkNoteText.textContent =
      status.note ?? "no note yet — the manager has not acted on this page";
    paintPerkLog();
  };
  paintPerk();
  onPerkStatusChange(paintPerk);
  onDiagnostic(paintPerkLog);
  perkChip.addEventListener("click", (event) => {
    event.stopPropagation();
    const next = perkNote.dataset.on !== "true";
    perkNote.dataset.on = String(next);
    perkChip.dataset.on = String(next);
  });
  const title = document.createElement("div");
  title.textContent = "Briefing";
  title.style.color = TEXT_WHITE;
  title.style.fontWeight = "bold";
  // name first, then the perk state: the title is what identifies the panel,
  // and the indicator reads as a status attached to it rather than a label
  // competing with it
  heading.append(title, perkChip);
  const age = document.createElement("span");
  age.className = "fh-briefing-age";
  const refresh = document.createElement("span");
  refresh.className = "fh-briefing-refresh";
  refresh.textContent = "refresh";
  const settingsLink = document.createElement("a");
  settingsLink.className = "fh-briefing-settings";
  settingsLink.href = SETTINGS_HREF;
  settingsLink.dataset.view = ".view-main";
  settingsLink.textContent = "⚙";
  settingsLink.title = "Farmhand settings";
  settingsLink.setAttribute("aria-label", "Farmhand settings");
  const controls = document.createElement("div");
  controls.className = "fh-briefing-controls";
  controls.append(age, refresh, settingsLink);
  head.append(heading, controls);

  const chip = document.createElement("div");
  chip.className = "fh-focus-chip";
  chip.dataset.on = "false";

  const tabs = document.createElement("div");
  tabs.className = "fh-briefing-tabs";
  const body = document.createElement("div");
  body.className = "fh-briefing-body";
  const main = document.createElement("div");
  main.className = "fh-briefing-main";
  main.append(tabs, body);
  // buddy.farm, searched from here and opened in here (see briefing/lookup.ts)
  const search = makeSearchBox((entry) => {
    const lookup = toLookup(entry);
    if (lookup) {
      openLookup(lookup);
    }
  });
  const strip = makeStatusStrip();
  panel.append(head, strip.element, search.element, perkNote, chip, main);
  document.body.append(button, panel);

  let active: TabId = "now";
  let context: Context | undefined;
  // A lookup replaces the active tab's body until you go back; walking
  // item → quest → item pushes, and back pops. The tabs stay put underneath,
  // so leaving is one press whatever depth you reached.
  const lookups: Lookup[] = [];
  let focused: Set<string> = new Set();
  getFocusedScopes()
    .then((scopeIds) => {
      focused = new Set(scopeIds);
      if (context) {
        draw();
      }
    })
    .catch((error) => {
      console.error("Failed to read the focused undertakings", error);
    });

  const persistFocus = (): void => {
    setFocusedScopes([...focused]).catch((error) => {
      console.error("Failed to save the focused undertakings", error);
    });
    draw();
  };

  // Add or remove one, never replace the set: focusing a second undertaking
  // that shares a material with the first is the case worth supporting.
  const toggleFocus = (scopeId: string): void => {
    if (focused.has(scopeId)) {
      focused.delete(scopeId);
    } else {
      focused.add(scopeId);
    }
    persistFocus();
  };

  const clearFocus = (): void => {
    focused = new Set();
    persistFocus();
  };

  const draw = (): void => {
    body.textContent = "";
    if (!context) {
      return;
    }
    // The way out of focus has to be visible from every tab, not only the one
    // you set it from -- otherwise a focus set days ago silently filters the
    // panel and reads as the panel being wrong.
    //
    // A scope id that no longer resolves is simply not drawn rather than
    // dropped from storage: a quest missing from one read of the page (a failed
    // fetch, a stale cache) would otherwise silently unfocus itself.
    const scopes = context.resolved.scopes.filter((entry) =>
      focused.has(entry.rootId)
    );
    chip.textContent = "";
    chip.dataset.on = String(scopes.length > 0);
    for (const scope of scopes) {
      const tag = document.createElement("div");
      tag.className = "fh-focus-tag";
      const chipLabel = document.createElement("span");
      chipLabel.textContent = scope.label;
      const clear = document.createElement("span");
      clear.className = "fh-chip-clear";
      clear.textContent = "✕";
      clear.title = `Stop focusing ${scope.label}`;
      clear.addEventListener("click", (event) => {
        event.stopPropagation();
        toggleFocus(scope.rootId);
      });
      tag.append(chipLabel, clear);
      chip.append(tag);
    }
    if (scopes.length > 1) {
      const all = document.createElement("span");
      all.className = "fh-focus-all";
      all.textContent = "clear all";
      all.addEventListener("click", (event) => {
        event.stopPropagation();
        clearFocus();
      });
      chip.append(all);
    }

    paintAge();
    const counts = getTabCounts(context);
    const lookup = lookups.at(-1);
    for (const tab of tabs.children) {
      const element = tab as HTMLElement;
      element.dataset.active = String(
        lookup === undefined && element.dataset.tab === active
      );
      const count = counts[element.dataset.tab as TabId];
      const badge = element.querySelector<HTMLElement>(".fh-tab-count");
      if (badge) {
        badge.textContent = count === undefined ? "" : String(count);
      }
    }
    if (lookup) {
      const bar = document.createElement("div");
      bar.className = "fh-lookup-bar";
      const back = document.createElement("span");
      back.className = "fh-lookup-back";
      back.textContent =
        lookups.length > 1
          ? `‹ ${lookups.at(-2)?.name ?? "back"}`
          : `‹ ${TABS.find((tab) => tab.id === active)?.label ?? "back"}`;
      back.addEventListener("click", (event) => {
        event.stopPropagation();
        lookups.pop();
        draw();
      });
      const kind = document.createElement("span");
      kind.className = "fh-lookup-kind";
      kind.textContent = lookup.kind;
      bar.append(back, kind);
      body.append(bar);
      const view = document.createElement("div");
      body.append(view, makeLoadingLine());
      const snapshot = context;
      renderLookup(view, snapshot, lookup, focused, openLookup)
        .catch((error) => {
          console.error("Failed to draw the lookup", error);
          view.append(
            makeLinkedLine(TEXT_GRAY, ["Could not load that from buddy.farm."])
          );
        })
        .finally(() => {
          body.querySelector(".fh-loading")?.remove();
        });
      return;
    }
    switch (active) {
      case "now": {
        renderNow(body, context, focused);

        break;
      }
      case "here": {
        renderHereTab(body, context, focused).catch((error) => {
          console.error("Failed to draw the Here tab", error);
        });

        break;
      }
      case "goals": {
        renderGoals(
          body,
          context,
          () => {
            // a removed goal changes the list itself, so reload before redrawing
            load(false);
          },
          focused,
          toggleFocus
        );

        break;
      }
      case "cap": {
        renderCapTab(body, () => {
          refreshCapTrackerNow().catch((error) => {
            console.error("Failed to refresh the cap tracker", error);
          });
        });

        break;
      }
      default: {
        renderCraftworks(body, context, () => load(true), focused);
        // the sets list only makes sense under a queue that was read; its own
        // "haven't read the page" line would repeat the one above
        if (context.craftworks) {
          renderSets(body, context, () => load(true));
        }
      }
    }
  };

  // The tracker refreshes itself off your actions, so the Cap tab and the
  // button's count follow it rather than the panel's own read.
  onCapTrackerChange(() => {
    setCapBadge();
    if (panel.dataset.open !== "true" || !context) {
      return;
    }
    if (active === "cap") {
      draw();
    } else if (active === "here" && context.mine) {
      // the tracker just learned a drop off the dig board (or read the
      // inventory again): the mine view is drawn from both
      refreshHere().catch((error) => {
        console.error("Failed to refresh the mine in view", error);
      });
    }
  });
  setCapBadge();

  // When the numbers in `context` were read. The panel outlives navigation, so
  // a figure on screen can be from any point in the session.
  let readAt: number | undefined;
  const paintAge = (): void => {
    age.textContent = readAt === undefined ? "" : `read ${formatAge(readAt)}`;
  };
  // Only while it is open, and only once a minute: the label's whole job is to
  // stop a five-minute-old number reading as live.
  setInterval(() => {
    if (panel.dataset.open === "true") {
      paintAge();
    }
  }, 30_000);
  // the strip's countdowns tick by the second, from cached state only
  setInterval(() => {
    if (panel.dataset.open === "true") {
      strip.paint();
    }
  }, 1000);

  let hasLoaded = false;
  let isLoading = false;
  let lastFieldReadAt = 0;
  const load = async (force: boolean): Promise<void> => {
    isLoading = true;
    body.textContent = "";
    age.textContent = "reading…";
    body.append(makeLinkedLine(TEXT_GRAY, ["Reading your farm…"]));
    try {
      context = await loadContext(force);
    } finally {
      isLoading = false;
    }
    readAt = Date.now();
    paintAge();
    const attention = summarizeAttention(
      context.advice,
      countReady(context.statuses)
    );
    setBadge(attention.count, attention.parts);
    draw();
  };

  // Live updates. Rebuild from cached state -- what the cap tracker re-read
  // while you played, a quest list the game just drew -- and redraw in place:
  // no "Reading..." flash, the scroll position kept. Bursts of actions are
  // batched, and the only request it can make is for something a game action
  // just marked stale.
  let quietTimer: NodeJS.Timeout | undefined;
  const refreshQuietly = async (): Promise<void> => {
    if (!hasLoaded || isLoading) {
      return;
    }
    // a two-press set load half-way through would be reset by a redraw
    if (panel.querySelector("[data-armed]")) {
      scheduleQuietRefresh(5000);
      return;
    }
    isLoading = true;
    let next: Context;
    try {
      next = await loadContext(false);
    } catch (error) {
      console.error("Live panel refresh failed", error);
      return;
    } finally {
      // eslint-disable-next-line require-atomic-updates
      isLoading = false;
    }
    context = next;
    readAt = Date.now();
    paintAge();
    const attention = summarizeAttention(
      next.advice,
      countReady(next.statuses)
    );
    setBadge(attention.count, attention.parts);
    if (panel.dataset.open === "true") {
      const scroll = body.scrollTop;
      draw();
      body.scrollTop = scroll;
    }
  };
  function scheduleQuietRefresh(wait = 1500): void {
    if (quietTimer) {
      clearTimeout(quietTimer);
    }
    quietTimer = setTimeout(() => {
      quietTimer = undefined;
      refreshQuietly().catch((error) => {
        console.error("Live panel refresh failed", error);
      });
    }, wait);
  }
  // only a change in what you hold matters; the tracker re-reads the same
  // counts often while you play
  let inventorySignature = "";
  inventoryState.onUpdate((snapshot) => {
    const signature = JSON.stringify(snapshot?.quantities ?? {});
    if (signature !== inventorySignature) {
      inventorySignature = signature;
      scheduleQuietRefresh();
    }
  });
  craftworksState.onUpdate(() => scheduleQuietRefresh());
  watchLiveState(() => scheduleQuietRefresh());

  const openLookup = (lookup: Lookup): void => {
    const top = lookups.at(-1);
    if (top && top.kind === lookup.kind && top.name === lookup.name) {
      return;
    }
    lookups.push(lookup);
    if (panel.dataset.open !== "true") {
      setOpen(true);
    }
    if (context) {
      draw();
    }
  };

  // A tab switch crossfades where the browser can do it (View Transitions;
  // the panel body is the only named element, so nothing else on the page
  // moves) and simply redraws where it can't. Reduced-motion users get the
  // plain redraw via the stylesheet.
  const selectTab = (id: TabId): void => {
    if (id === active && lookups.length === 0) {
      return;
    }
    lookups.length = 0;
    active = id;
    if (typeof document.startViewTransition === "function") {
      document.startViewTransition(() => {
        draw();
      });
      return;
    }
    draw();
  };
  for (const tab of TABS) {
    const element = document.createElement("div");
    element.className = "fh-tab";
    element.dataset.tab = tab.id;
    const tabIcon = document.createElement("i");
    tabIcon.className = `fa-solid fa-fw ${tab.icon} fh-tab-icon`;
    tabIcon.setAttribute("aria-hidden", "true");
    const tabLabel = document.createElement("span");
    tabLabel.className = "fh-tab-label";
    tabLabel.textContent = tab.label;
    const tabCount = document.createElement("span");
    tabCount.className = "fh-tab-count";
    element.append(tabIcon, tabLabel, tabCount);
    element.addEventListener("click", (event) => {
      event.stopPropagation();
      selectTab(tab.id);
    });
    tabs.append(element);
  }

  // Nothing is fetched until the panel is opened. It costs three page fetches
  // plus buddy.farm lookups, and the home page already refetches itself every
  // minute while a meal cooks, so an eager panel would become a steady
  // background load.
  // (hasLoaded is declared with the loaders above)

  // On a wide screen the game is three columns -- menu, page, chat -- and the
  // panel, pinned to the window's left edge at its full width, sat on top of
  // the menu. It opens over the page column instead, as wide as that allows.
  const placePanel = (): void => {
    const pageColumn = document.querySelector<HTMLElement>(".view-main");
    const rect = pageColumn?.getBoundingClientRect();
    if (!rect || window.innerWidth < 1024 || rect.width < 560) {
      panel.style.removeProperty("left");
      panel.style.removeProperty("width");
      return;
    }
    panel.style.left = `${Math.round(rect.left + 8)}px`;
    panel.style.width = `${Math.round(Math.min(920, rect.width - 16))}px`;
  };
  window.addEventListener("resize", () => {
    if (panel.dataset.open === "true") {
      placePanel();
    }
  });

  const setOpen = (open: boolean): void => {
    panel.dataset.open = String(open);
    button.dataset.open = String(open);
    if (!open) {
      return;
    }
    placePanel();
    strip.paint();
    // The strip's crop pill needs the farm page for a real countdown: the
    // home summary and the plant-all reply only say how many plots are
    // growing. Read it on open when nothing is known, or when all that is
    // known is a count -- at most once every few minutes.
    const field = farmStatusState.read(undefined);
    const needsTimer =
      !field ||
      (field.status === CropStatus.GROWING && field.isEstimate === true);
    if (needsTimer && Date.now() - lastFieldReadAt > FIELD_READ_MIN_MS) {
      lastFieldReadAt = Date.now();
      farmStatusState.get({ ignoreCache: true }).catch((error) => {
        console.error("Failed to read the field for the strip", error);
      });
    }
    if (!hasLoaded) {
      hasLoaded = true;
      load(false);
      return;
    }
    // The panel outlives page navigation, so what it knows about where you are
    // standing goes stale the moment you walk somewhere else. Comparing routes
    // to detect that does not work -- the hash often does not change -- and
    // both lookups behind this are cached, so simply re-derive it every time.
    refreshHere();
    // whatever changed while it was closed: drawn already from the last read,
    // brought up to date in place a moment later
    scheduleQuietRefresh(300);
  };

  const refreshHere = async (): Promise<void> => {
    const previous = context;
    if (!previous) {
      return;
    }
    const [here, mine] = await Promise.all([getHere(), getMine()]);
    // a full reload may have replaced the context while this was in flight;
    // its `here` is already current, so leave it alone
    if (context !== previous) {
      return;
    }
    // Nothing moved, nothing to redraw: this also runs on every page
    // transition now, most of which are between pages that are not
    // locations, and a redraw would throw away a lookup you were reading.
    // A mine also redraws as the board teaches it a new drop.
    if (
      here?.location.name === previous.here?.location.name &&
      here?.stamina === previous.here?.stamina &&
      mine?.key === previous.mine?.key &&
      mine?.drops.length === previous.mine?.drops.length &&
      mine?.stamina === previous.mine?.stamina
    ) {
      return;
    }
    context = { ...previous, here, mine };
    draw();
  };

  // On a desktop the panel sits open beside the game, so walking from town to
  // the Misty Forest never re-opened it and "here" stayed wherever it was
  // first read. A phone closes and re-opens the panel around every move, which
  // is why the Now tab followed you there and not on a PC. Only while open and
  // loaded: nothing is fetched for a closed panel, as before.
  onPageTransition(() => {
    if (panel.dataset.open === "true" && hasLoaded) {
      refreshHere().catch((error) => {
        console.error("Failed to refresh the panel's location", error);
      });
    }
  });

  button.addEventListener("click", (event) => {
    event.stopPropagation();
    setOpen(panel.dataset.open !== "true");
  });
  refresh.addEventListener("click", (event) => {
    event.stopPropagation();
    load(true);
  });
  panel.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest("a")) {
      setOpen(false);
      return;
    }
    event.stopPropagation();
  });
  // Deliberately not closed by clicks elsewhere on the page. The whole point
  // while exploring is to read the advice and keep pressing Continue, and an
  // outside-click-to-close made the panel vanish on the first press.
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      setOpen(false);
      return;
    }
    // Ctrl/⌘-K: the panel, with the search ready to type into, from anywhere
    // in the game -- the shortcut every launcher uses, and one the game does
    // not bind
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      const target = event.target as HTMLElement | null;
      if (target?.closest("#chatarea, textarea") && !event.metaKey) {
        return;
      }
      event.preventDefault();
      setOpen(true);
      search.focus();
    }
  });

  setOpen(false);
  primeBadge();
};

// Show a count before the panel has ever been opened, using only what is
// already in GM storage. `doNotFetch` means this cannot cost a request, so a
// stale-but-free number beats no number at all; opening the panel corrects it.
const primeBadge = async (): Promise<void> => {
  const [snapshot, craftworks] = await Promise.all([
    orUndefined(inventoryState.get({ doNotFetch: true })),
    orUndefined(craftworksState.get({ doNotFetch: true })),
  ]);
  if (!craftworks) {
    return;
  }
  // requests are not counted here: reading them costs a fetch, and this runs
  // before the panel has been opened. Marked stale so the tooltip says so
  // rather than implying it is the whole picture.
  const advice = adviseOnSlots(craftworks.slots, snapshot?.cap);
  const attention = summarizeAttention(advice, { onHand: 0, craftFirst: 0 });
  setBadge(attention.count, attention.parts, true);
};

export const briefingPanel: Feature = {
  settings: [SETTING_BRIEFING_PANEL],
  onInitialize: (settings) => {
    if (!settings[SettingId.BRIEFING_PANEL]) {
      return;
    }
    ensurePanel();
  },
  onPageLoad: (settings) => {
    if (!settings[SettingId.BRIEFING_PANEL]) {
      document.querySelector(`#${BUTTON_ID}`)?.remove();
      document.querySelector(`#${PANEL_ID}`)?.remove();
      return;
    }
    // cheap: returns immediately once the button exists. Covers the case where
    // initialization ran before the game shell was ready.
    ensurePanel();
  },
};
