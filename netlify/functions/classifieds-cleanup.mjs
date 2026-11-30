/* Reader Classifieds tidy-up, once a day: deletes ads and their photos 30
   days after they end, are rejected or are taken down, and old email-check
   counts (netlify/lib/classifieds.mjs, cleanup()). */
import { getStore } from "@netlify/blobs";
import { cleanup } from "../lib/classifieds.mjs";

export default async () => {
  const store = getStore({ name: "classifieds", consistency: "strong" });
  const limits = getStore({ name: "classifieds-limits", consistency: "strong" });
  const deleted = await cleanup(store, limits);
  console.log(`Classifieds cleanup: ${deleted} old ad(s) deleted.`);
};

export const config = {
  schedule: "30 8 * * *",
};
