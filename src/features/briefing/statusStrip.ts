import {
  CropStatus,
  farmIdState,
  farmStatusState,
} from "~/api/farmrpg/apis/farm";
import { mealsStatusState } from "~/api/farmrpg/apis/meals";
import { plural } from "./shared";

// The strip under the panel's title: the live timers of the farm at a glance,
// on every tab. Crops and meals are the two clocks that make you come back,
// and neither had a place in the panel -- the crop banner only shows away
// from the farm and the meal banner only on pages with room for banners.
//
// Read-only and free: it reads the cached states the banners already keep
// current (never get(), which can fetch), and repaints on their updates and
// once a second while the panel is open, for the countdowns.

export interface StatusStrip {
  element: HTMLElement;
  paint: () => void;
}

const formatCountdown = (ms: number): string => {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}h ${minutes.toString().padStart(2, "0")}m`;
  }
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
};

const makePill = (icon: string): HTMLAnchorElement => {
  const pill = document.createElement("a");
  pill.className = "fh-pill";
  const glyph = document.createElement("i");
  glyph.className = `fa-solid fa-fw ${icon}`;
  glyph.setAttribute("aria-hidden", "true");
  const text = document.createElement("span");
  pill.append(glyph, text);
  return pill;
};

const setPill = (
  pill: HTMLAnchorElement,
  text: string,
  tone: "ok" | "warn" | "muted" | "accent",
  title: string,
  href?: string
): void => {
  pill.dataset.tone = tone;
  pill.title = title;
  const label = pill.querySelector("span");
  if (label && label.textContent !== text) {
    label.textContent = text;
  }
  if (href) {
    pill.href = href;
  } else {
    pill.removeAttribute("href");
  }
};

export const makeStatusStrip = (): StatusStrip => {
  const element = document.createElement("div");
  element.className = "fh-strip";
  const crops = makePill("fa-seedling");
  const meals = makePill("fa-utensils");
  element.append(crops, meals);

  const paint = (): void => {
    const farmId = farmIdState.read(undefined);
    const farmHref =
      farmId !== undefined && farmId > 0 ? `xfarm.php?id=${farmId}` : undefined;
    const field = farmStatusState.read(undefined);
    if (!field) {
      setPill(
        crops,
        "crops ?",
        "muted",
        "Crop status not read yet this session",
        farmHref
      );
    } else if (field.status === CropStatus.READY) {
      setPill(
        crops,
        field.count > 0 ? `${field.count} ready` : "ready",
        "ok",
        "Crops are ready to harvest",
        farmHref
      );
    } else if (field.status === CropStatus.GROWING) {
      const isTimed =
        !field.isEstimate &&
        Number.isFinite(field.readyAt) &&
        field.readyAt > Date.now();
      setPill(
        crops,
        isTimed
          ? `ready in ${formatCountdown(field.readyAt - Date.now())}`
          : [field.count > 0 ? field.count : "", "growing"].join(" ").trim(),
        "accent",
        `${plural(field.count, "plot")} growing`,
        farmHref
      );
    } else {
      setPill(crops, "fields empty", "warn", "Nothing planted", farmHref);
    }

    const active = (mealsStatusState.read(undefined)?.meals ?? []).filter(
      (meal) => meal.finishedAt > Date.now()
    );
    if (active.length === 0) {
      meals.hidden = true;
    } else {
      meals.hidden = false;
      const next = Math.min(...active.map((meal) => meal.finishedAt));
      setPill(
        meals,
        `${
          active.length === 1 ? active[0].meal : plural(active.length, "meal")
        } · ${formatCountdown(next - Date.now())}`,
        "accent",
        active
          .map(
            (meal) =>
              `${meal.meal}: ${formatCountdown(meal.finishedAt - Date.now())}`
          )
          .join("\n")
      );
    }
  };

  farmStatusState.onUpdate(paint);
  farmIdState.onUpdate(paint);
  mealsStatusState.onUpdate(paint);
  paint();
  return { element, paint };
};
