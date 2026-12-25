// Combines every recipe into index.json, the one file that gsam downloads.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseRecipe } from "../src/data/recipe.ts";

const root = join(import.meta.dirname, "..");
const recipes = readdirSync(join(root, "recipes"), {
  recursive: true,
  encoding: "utf8",
})
  .filter((file) => file.endsWith(".json"))
  .sort()
  .map((file) => {
    const text = readFileSync(join(root, "recipes", file), "utf8");
    parseRecipe(text);
    return JSON.parse(text) as unknown;
  });
mkdirSync(join(root, "dist"), { recursive: true });
writeFileSync(join(root, "dist/index.json"), JSON.stringify(recipes));
console.log(`Wrote ${recipes.length} recipes to dist/index.json`);
