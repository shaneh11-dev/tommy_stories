/* Posts one queued story to the Tommy Stories Facebook Page each hour, 8 a.m.
   to 5 p.m. Eastern, Sunday to Friday (no Saturdays) (netlify/lib/facebook.mjs explains the
   queue and the settings).

   The schedule is in UTC and covers both winter and summer time; the code
   checks the Eastern hour and does nothing outside posting hours except
   check that the token still works. Scheduled functions run only on the live
   site. To stop posting, set FB_POSTING to off in Netlify. */
import { getStore } from "@netlify/blobs";
import { makeSender } from "../lib/mailer.mjs";
import { runHour } from "../lib/facebook.mjs";

const SUPPORT = "support@tommystories.com";

export default async () => {
  const send = makeSender();
  const alert = async (subject, text) => {
    if (!send) return console.log(`Alert (email off): ${subject}`);
    try {
      await send({ to: SUPPORT, subject, text });
    } catch (error) {
      console.error(`Alert email failed: ${error.message}`);
    }
  };
  const store = getStore({ name: "facebook-posts", consistency: "strong" });
  const env = { ...process.env, SITE: process.env.URL || "https://tommystories.com" };
  try {
    console.log(await runHour({ env, store, alert }));
  } catch (error) {
    console.error(error.message);
  }
};

export const config = {
  // Every hour on the hour, 12:00 to 22:00 UTC, Sunday to Friday: that is
  // 7 a.m. to 5 p.m. Eastern in winter and 8 a.m. to 6 p.m. in summer.
  schedule: "0 12-22 * * 0-5",
};
