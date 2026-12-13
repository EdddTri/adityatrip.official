// Multinomial naive Bayes with Laplace smoothing, trained once per worker.
// These hand-written English examples are deliberately small and auditable.
const examples = {
  gentle: [
    "tired drained exhausted and sleepy",
    "low energy after a long week",
    "worn out need a break",
    "slow quiet calm and peaceful",
    "rest relax unwind recharge",
    "chill laid back easy going",
    "stressed anxious overwhelmed need space",
    "a lazy relaxing afternoon",
    "tired but wants to do something fun",
    "burnt out want some downtime",
    "feeling down and want to take it easy",
    "slow and cosy please",
  ],
  active: [
    "feeling adventurous energetic and excited",
    "high energy want to explore",
    "ready for a fun adventure",
    "curious about new things",
    "social upbeat lively and playful",
    "active day outside",
    "bored want to try something new",
    "busy day packed with variety",
    "excited about exploring the city",
    "restless looking for a challenge",
    "happy and full of energy",
    "feeling spontaneous and creative",
  ],
};
const tokenize = (text: string) => text.toLowerCase().match(/[a-z]+/g) ?? [];
const vocabulary = new Set<string>();
function train(samples: string[]) {
  const words = tokenize(samples.join(" "));
  const counts = new Map<string, number>();
  for (const word of words) {
    vocabulary.add(word);
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return (word: string) =>
    Math.log(((counts.get(word) ?? 0) + 1) / (words.length + vocabulary.size));
}
const gentle = train(examples.gentle),
  active = train(examples.active);

export function classifyMood(mood: string) {
  const words = tokenize(
    mood.replace(/\bnot (?:tired|sleepy|exhausted)\b/gi, "energetic"),
  );
  const evidence = words
    .filter((word) => vocabulary.has(word))
    .reduce((sum, word) => sum + gentle(word) - active(word), 0);
  return evidence > 0.4 ? "gentle" : evidence < -0.4 ? "active" : "flexible";
}
