/**
 * The Assistant's search helpers, free of the database: which words of a question are
 * worth a full-text search, how word and meaning matches merge into one list, and
 * which stated calories are too implausible to trust.
 */

/**
 * Words that carry no food meaning. The full-text search ORs every word as a prefix, so
 * "something for a cosy evening" would otherwise match every recipe that says "for"
 * or "a" (and "so*" anything). English and German, the library's languages.
 */
const STOP_WORDS = new Set(
  `a about above after again all also am an and any are as at be because been before being
  best but by can could did do does doing done for from get give good great had has have
  having he her here him his how i idea ideas if in into is it its just like make me meal
  meals more most my need no not now of on one or other our out over please recipe
  recipes really show so some something suggest than that the their them then there these
  they this those to tonight today too try under up us very want was we were what when where
  which while who why will with would you your
  aber alle alles als am an auch auf aus bei bin bis bitte da das dass dem den der des die
  doch du ein eine einem einen einer eines es etwas für gib habe haben hast heute ich ihr im
  in ist ja kann kannst mal man mein meine mich mir mit nach nicht noch nur oder ohne rezept
  rezepte sehr sein sind so soll und uns unter vom von vor was welche wenn wie will
  wir zu zum zur`.split(/\s+/)
);

/** The question's food words, for a full-text search; empty when none are left. */
export function searchWords(text: string): string {
  return text
    .split(/[^\p{L}\p{N}'-]+/u)
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word.toLowerCase()))
    .join(" ");
}

/** Reciprocal rank fusion's damping constant: the usual 60. */
const RRF_K = 60;

export interface Ranking {
  ids: readonly string[];
  /** How much this list counts; 1 is a full vote. */
  weight?: number;
}

/**
 * Merge ranked id lists into one: each list adds weight/(60 + rank) to an id's score, so
 * an id high on several lists beats one that tops only one. Ties keep the first list's order.
 */
export function fuseRankings(...rankings: readonly Ranking[]): string[] {
  const scores = new Map<string, number>();

  for (const { ids, weight = 1 } of rankings) {
    ids.forEach((id, index) => {
      scores.set(id, (scores.get(id) ?? 0) + weight / (RRF_K + index + 1));
    });
  }

  return [...scores.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

/**
 * Above this, calories per serving are almost always a whole-recipe figure or an import
 * error, not a portion: treated as unknown rather than trusted or shown.
 */
export const MAX_PLAUSIBLE_CALORIES = 1500;

export function plausibleCalories(calories: number | null | undefined): number | null {
  if (typeof calories !== "number" || !Number.isFinite(calories)) return null;
  if (calories <= 0 || calories > MAX_PLAUSIBLE_CALORIES) return null;

  return Math.round(calories);
}
