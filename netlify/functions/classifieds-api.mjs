/* Reader Classifieds actions: checking a subscriber's email, signing out,
   receiving a posted car, and the review page support@ uses to approve or
   take down ads. All the work is in netlify/lib/classifieds.mjs.

   Settings in Netlify (README, "Reader Classifieds"):
   - STRIPE_SECRET_KEY: a restricted Stripe key that can read Customers and
     Subscriptions. Without it, only emails on CLASSIFIEDS_ALLOW get in.
   - CLASSIFIEDS_ALLOW (optional): extra subscriber emails, separated by
     commas, for people who pay by check or receive a gift subscription.
   - SMTP_USER and SMTP_PASS: the same Zoho settings the other emails use. */
import { getStore } from "@netlify/blobs";
import { makeSender } from "../lib/mailer.mjs";
import { getSecret, handleApi } from "../lib/classifieds.mjs";

export default async (req, context) => {
  const store = getStore({ name: "classifieds", consistency: "strong" });
  const limits = getStore({ name: "classifieds-limits", consistency: "strong" });
  const secret = await getSecret(getStore({ name: "classifieds-config", consistency: "strong" }));
  return handleApi(req, {
    store,
    limits,
    secret,
    stripeKey: process.env.STRIPE_SECRET_KEY,
    allowList: process.env.CLASSIFIEDS_ALLOW || "",
    send: makeSender(),
    site: process.env.URL,
    ip: context && context.ip,
  });
};

export const config = {
  path: "/api/classifieds/*",
};
