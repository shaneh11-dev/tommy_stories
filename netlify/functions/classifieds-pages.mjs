/* Reader Classifieds pages: /classifieds/ (the cars for sale), the
   subscriber check, the "Post your car" form, each car's page (subscribers
   only) and the cars' photos. All the work is in netlify/lib/classifieds.mjs;
   the README section "Reader Classifieds" explains the whole feature. */
import { getStore } from "@netlify/blobs";
import { getSecret, handlePages } from "../lib/classifieds.mjs";

export default async (req) => {
  const store = getStore({ name: "classifieds", consistency: "strong" });
  const secret = await getSecret(getStore({ name: "classifieds-config", consistency: "strong" }));
  return handlePages(req, { store, secret, site: process.env.URL });
};

export const config = {
  path: ["/classifieds", "/classifieds/*"],
};
