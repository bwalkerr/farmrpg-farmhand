import { Feature, FeatureSetting } from "../utils/feature";
import { mealsStatusState } from "~/api/farmrpg/apis/meals";
import {
  NotificationId,
  removeNotification,
  sendNotification,
} from "~/utils/notifications";
import { SettingId } from "~/utils/settings";

const SETTING_MEAL_NOTIFICATIONS: FeatureSetting = {
  id: SettingId.MEAL_NOTIFICATIONS,
  title: "Meal Notifications",
  description: `
    Show notification when meals are active with their countdowns
  `,
  type: "boolean",
  defaultValue: true,
};

let mealInterval: number | undefined;

const stopTicking = (): void => {
  clearInterval(mealInterval);
  // Reset, or the `!mealInterval` guard below never starts a ticker again:
  // the countdown froze for every meal eaten after the last one ran out.
  mealInterval = undefined;
};

const renderMeals = async (): Promise<void> => {
  // Cached only. This runs every second, and a plain get() refetched the home
  // page whenever the 60 s cache lapsed -- a background request a minute for
  // as long as any meal was running. The home page's own loads (and using an
  // item) keep this state current through its interceptors.
  const mealStatus = await mealsStatusState.get({ doNotFetch: true });
  if (!mealStatus || mealStatus.meals.length === 0) {
    stopTicking();
    removeNotification(NotificationId.MEAL);
    return;
  }
  const now = Date.now();
  const running = mealStatus.meals.filter((meal) => meal.finishedAt > now);
  if (running.length !== mealStatus.meals.length) {
    // one update for every meal that ran out, which re-renders through
    // onUpdate -- not one set() per expired meal from inside the render
    await mealsStatusState.set({ meals: running });
    return;
  }
  sendNotification({
    class: "btnorange",
    id: NotificationId.MEAL,
    text: `${running.length} meal${
      running.length === 1 ? "" : "s"
    } active: ${running
      .map((active) => {
        const secondsLeft = Math.ceil((active.finishedAt - now) / 1000);
        const minutes = Math.floor(secondsLeft / 60);
        const seconds = secondsLeft % 60;
        return `${active.meal} (${minutes}:${seconds
          .toString()
          .padStart(2, "0")})`;
      })
      .join(", ")}`,
  });
  if (!mealInterval) {
    mealInterval = setInterval(renderMeals, 1 * 1000) as unknown as number;
  }
};

export const mealNotifications: Feature = {
  settings: [SETTING_MEAL_NOTIFICATIONS],
  onInitialize: (settings) => {
    if (!settings[SettingId.MEAL_NOTIFICATIONS]) {
      return;
    }
    mealsStatusState.onUpdate(renderMeals);
  },
};
