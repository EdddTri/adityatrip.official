import type { Call } from "./openai.ts";
import type { Place, Preferences } from "./types.ts";

const mustHave: Record<string, RegExp> = {
  food: /\b(?:food|meals?|lunch|dinner|brunch|breakfast|caf[eé]|snack|restaurant)\b/i,
  walks: /\b(?:walk|walks|walking|stroll)\b/i,
  music: /\b(?:music|concert|gig|performance)\b/i,
  art: /\b(?:art|gallery|museum|painting)\b/i,
  books: /\b(?:books?|reading|library|bookstore)\b/i,
  nature: /\b(?:nature|greenery|gardens?)\b/i,
};

// The fallback also protects sole interests and explicit requirements during outages.
export function basicIntent(interests: string[], mood: string) {
  const liveMusic =
    !/\b(?:optional|if possible|would be nice)\b/i.test(mood) &&
    /\b(live (?:music|band|concert|performance|gig|show)|concert|gig)\b/i.test(
      mood,
    ) &&
    !/\b(no|without|avoid|skip|don't want|do not want)\s+(a )?(live|concert|gig)\b/i.test(
      mood,
    );
  const required = new Set(interests.length === 1 ? interests : []);
  for (const phrase of mood.split(
    /[,.;!?]|\b(?:but|optional|maybe|ideally|if possible)\b/i,
  )) {
    if (
      !/\b(must|need|only|essential|required|non-negotiable|have to)\b/i.test(
        phrase,
      ) ||
      /\b(no|not|without|don't|avoid)\b/i.test(phrase)
    )
      continue;
    for (const [key, re] of Object.entries(mustHave))
      if (re.test(phrase)) required.add(key);
  }
  if (liveMusic) required.add("music");
  return {
    primaryIntent: required.size === 1 ? [...required][0] : "mixed",
    requiredInterests: [...required],
    liveMusic,
  };
}

export function mergeIntent(p: Preferences, hint: Call["intent"]): Preferences {
  const vegan = p.vegan || hint.diet === "vegan";
  // A chip is a preference. Require evidence in the user's own words
  // before letting the model turn it into a hard requirement.
  const liveMusic =
    p.liveMusic ||
    (hint.liveMusic &&
      /\b(live|concert|performances?|gig|recital|band|on stage)\b/i.test(
        p.mood,
      ));
  const allRequired =
    /\b(?:all|both|every)\s+(?:of\s+)?(?:my |the |these )?(?:interests|choices|activities|selections)\b/i.test(
      p.mood,
    );
  const requiredInterests = [
    ...new Set([
      ...p.requiredInterests,
      ...hint.requiredInterests.filter(
        (i) =>
          p.interests.includes(i) &&
          (allRequired ||
            (Object.hasOwn(mustHave, i) && mustHave[i].test(p.mood))),
      ),
      ...(liveMusic ? ["music"] : []),
    ]),
  ];
  return {
    ...p,
    requiredInterests,
    liveMusic,
    vegan,
    vegetarian: p.vegetarian || vegan || hint.diet === "vegetarian",
    primaryIntent:
      requiredInterests.length === 1
        ? requiredInterests[0]
        : p.interests.includes(hint.primaryIntent)
          ? hint.primaryIntent
          : "mixed",
    interests: [...new Set([...p.interests, ...requiredInterests])],
    pace: hint.pace,
    lowEnergy: hint.pace === "gentle",
  };
}

export function matches(place: Place, interest: string) {
  return interest === "food"
    ? place.kind === "food"
    : place.interests.some((t) => t === interest);
}
export function coversIntent(stops: Place[], p: Preferences) {
  // None of our sources supplies live performance listings.
  return (
    !p.liveMusic &&
    p.requiredInterests.every((i) => stops.some((s) => matches(s, i))) &&
    p.interests.some((i) => stops.some((s) => matches(s, i)))
  );
}
export function relevant(place: Place, p: Preferences) {
  if (p.liveMusic) return false;
  if (
    p.requiredInterests.length === 1 &&
    /\bonly\b/i.test(p.mood) &&
    !/\bnot only\b/i.test(p.mood)
  )
    return matches(place, p.requiredInterests[0]);
  return p.interests.some((i) => matches(place, i));
}
