import { catalog } from "./catalog.ts";
import { coversIntent, relevant } from "./intent.ts";
import type { Clarification, Place, Preferences } from "./types.ts";

function clock(min: number) {
  return [Math.floor(min / 60), min % 60]
    .map((v) => String(v).padStart(2, "0"))
    .join(":");
}

// Suggest a single change only when it can unlock a matching stop. The user
// must accept before we apply it. Dietary and access constraints stay intact.
export function askForChange(
  p: Preferences,
  places: Place[],
  live: boolean,
): Clarification {
  if (p.liveMusic)
    return {
      reason:
        "I don’t have a verified live performance listing for " +
        p.city +
        ". A playlist or gallery visit wouldn’t meet that request.",
      question:
        "Would a listening session at home work, or would you like to change the request?",
      edit: "mood",
    };
  const meal = p.requiredInterests.includes("food");
  const subject = meal
    ? p.vegan
      ? "a vegan meal"
      : p.vegetarian
        ? "a vegetarian meal"
        : "a meal"
    : "an outing for " +
      (p.requiredInterests.length ? p.requiredInterests : p.interests).join(
        ", ",
      );
  const reason =
    "I couldn’t find " +
    subject +
    " in " +
    p.city +
    " that fits your time, budget and constraints.";
  const pool = [
    ...new Map([...catalog, ...places].map((s) => [s.id, s])).values(),
  ].filter(
    (s) =>
      s.city === p.city &&
      s.dataKind !== "illustrative" &&
      relevant(s, p) &&
      coversIntent([s], p) &&
      (!p.indoors || s.indoor) &&
      (!p.noWalking || !s.walking) &&
      (!p.quiet || s.crowd !== "high") &&
      (s.kind !== "food" ||
        ((!p.vegan || s.vegan) && (!p.vegetarian || s.vegetarian))),
  );
  function fits(s: Place, start: number, length: number) {
    const arrival = Math.max(start, s.open);
    return (
      start + length <= 1440 &&
      arrival - start <= 15 &&
      arrival <= (s.lastEntry ?? s.close) &&
      arrival + s.duration <= s.close &&
      arrival + s.duration + Math.min(15, Math.floor(length / 10)) <=
        start + length
    );
  }
  const total = (s: Place) => s.cost + Math.ceil(s.cost * 0.15);
  const affordable = pool.filter((s) => total(s) <= p.budget);
  const later = affordable
    .filter((s) => s.open > p.startMinutes + 15 && fits(s, s.open, p.minutes))
    .sort((a, b) => a.open - b.open)[0];
  if (later) {
    const start_time = clock(later.open);
    return {
      reason:
        later.name +
        " has a planning window starting at " +
        start_time +
        ", more than 15 minutes after your requested start.",
      question: "Would you like to start later?",
      edit: "start-time",
      action: { label: "Start at " + start_time, change: { start_time } },
    };
  }
  const paid = pool
    .filter((s) => total(s) > p.budget && fits(s, p.startMinutes, p.minutes))
    .sort((a, b) => total(a) - total(b))[0];
  if (paid) {
    const budget = total(paid);
    return {
      reason:
        reason +
        " " +
        paid.name +
        " would need an estimated ₹" +
        budget +
        " including the reserve.",
      question:
        "Would you like to change the budget or keep it at ₹" +
        p.budget +
        " for a home idea?",
      edit: "budget",
      action: { label: "Try ₹" + budget, change: { budget } },
    };
  }
  for (const hours of [1, 2, 3, 4, 6, 8]) {
    if (hours * 60 <= p.minutes) continue;
    const stop = affordable.find((s) => fits(s, p.startMinutes, hours * 60));
    if (stop) {
      const available_time = hours === 1 ? "1 hour" : hours + " hours";
      return {
        reason: stop.name + " needs more time once the buffer is included.",
        question: "Can you spare " + available_time + "?",
        edit: "available-time",
        action: { label: "Try " + available_time, change: { available_time } },
      };
    }
  }
  if (
    meal &&
    p.vegan &&
    p.budget > 0 &&
    !p.widerFoodSearch &&
    live &&
    !pool.length
  ) {
    return {
      reason:
        "I couldn’t find a matching meal with a vegan tag in the nearby results or city guide.",
      question: "Search for vegan places within 5 km of the city search point?",
      edit: "constraints",
      action: {
        label: "Search within 5 km",
        change: { widerFoodSearch: true },
      },
    };
  }
  if (meal && p.budget === 0)
    return {
      reason: "I couldn’t find a verified free meal within your limits.",
      question:
        "Would you like to edit the budget or use what you have at home?",
      edit: "budget",
    };
  return {
    reason:
      (p.widerFoodSearch
        ? "The wider search returned no suitable match. "
        : "") + reason,
    question:
      "Would you like to edit your preferences or try a free idea at home?",
    edit: meal ? "constraints" : "interests",
  };
}
