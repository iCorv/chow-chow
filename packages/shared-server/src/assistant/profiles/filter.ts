/**
 * Filters on recipe profiles, for what a recipe's text rarely states: "not too heavy",
 * "a side", "to make ahead". A recipe without a profile yet cannot be said to match.
 */
import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";

import { recipes } from "@norish/db/schema";

import type { ProfileCheck, RecipeProfile } from "./profile";

export interface ProfileFilter {
  course?: RecipeProfile["course"][];
  heaviness?: RecipeProfile["heaviness"][];
  effort?: RecipeProfile["effort"][];
  served?: RecipeProfile["served"];
  /** One occasion it suits, such as "guests" or "meal prep". */
  occasion?: string;
  /** One diet or eater it suits, such as "vegetarian" or "kids". */
  suits?: string;
  makeAhead?: boolean;
  /** Household checks the recipe must pass, as written or with its swap. */
  workable?: ProfileCheck[];
}

export function hasProfileFilter(filter: ProfileFilter): boolean {
  return Object.values(filter).some((value) =>
    Array.isArray(value) ? value.length > 0 : value !== undefined && value !== ""
  );
}

/** One condition on `recipes`; undefined when the filter asks for nothing. */
export function profileFilterSql(filter: ProfileFilter): SQL | undefined {
  if (!hasProfileFilter(filter)) return undefined;
  const checks: SQL[] = [];
  const anyOf = (field: string, values: readonly string[] | undefined) => {
    if (values?.length)
      checks.push(sql`p."profile"->>${field} = ANY(${sql.param([...values])}::text[])`);
  };
  const contains = (field: string, value: string | undefined) => {
    const wanted = value?.trim().toLowerCase();

    if (wanted) checks.push(sql`p."profile"->${field} ? ${wanted}`);
  };

  anyOf("course", filter.course);
  anyOf("heaviness", filter.heaviness);
  anyOf("effort", filter.effort);
  // A dish good warm or cold suits either wish.
  if (filter.served && filter.served !== "either") anyOf("served", [filter.served, "either"]);
  contains("occasions", filter.occasion);
  contains("suits", filter.suits);
  if (filter.makeAhead !== undefined) {
    checks.push(sql`(p."profile"->>'makeAhead')::boolean = ${filter.makeAhead}`);
  }

  for (const check of new Set(filter.workable ?? [])) {
    checks.push(sql`p."profile"->'checks'->${check}->>'verdict' IN ('fits', 'adaptable')`);
  }

  return sql`EXISTS (SELECT 1 FROM "assistant_recipe_profiles" p
    WHERE p."recipe_id" = ${recipes.id} AND ${sql.join(checks, sql` AND `)})`;
}
