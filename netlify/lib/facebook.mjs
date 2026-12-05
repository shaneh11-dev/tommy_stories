/* Posting the day's stories to the Tommy Stories Facebook Page.

   The posts for each weekday are in social/queue/YYYY-MM-DD.json (written by
   tools/build_fb_queue.py), one for each hour from 8 a.m. to 5 p.m. Eastern, Sunday to Friday.
   netlify/functions/facebook-poster.mjs calls runHour() every hour.

   Settings in Netlify (never in the code):
     FB_PAGE_ID     the Page's id
     FB_PAGE_TOKEN  a long-lived Page access token with pages_manage_posts
     FB_POSTING     set to "off" to stop all posting (anything else = on)

   Each post is recorded in the "facebook-posts" Blobs store under its date
   and hour, so a post never goes out twice. */

export const GRAPH = "https://graph.facebook.com/v27.0";
export const TIMEZONE = "America/New_York";
export const FIRST_HOUR = 8;
export const LAST_HOUR = 17;

/* The Eastern date, hour and weekday for a moment in time. */
export function easternNow(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
      weekday: "short",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    weekday: parts.weekday,
  };
}

export function isPostingHour({ hour, weekday }) {
  return weekday !== "Sat" && hour >= FIRST_HOUR && hour <= LAST_HOUR;
}

/* Reads a day's queue from the live site. Returns null if there is none. */
export async function loadQueue(date, { site, fetchImpl = fetch }) {
  const res = await fetchImpl(`${site}/social/queue/${date}.json`, { headers: { accept: "application/json" } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`queue for ${date}: HTTP ${res.status}`);
  const queue = await res.json();
  if (!queue || queue.date !== date || !Array.isArray(queue.posts)) throw new Error(`queue for ${date} is malformed`);
  return queue;
}

export async function postToPage(message, { pageId, token, fetchImpl = fetch }) {
  const body = new URLSearchParams({ message, access_token: token });
  const res = await fetchImpl(`${GRAPH}/${encodeURIComponent(pageId)}/feed`, { method: "POST", body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.id) {
    const reason = (data.error && data.error.message) || `HTTP ${res.status}`;
    throw new Error(`Facebook refused the post: ${reason}`);
  }
  return data.id;
}

/* Checks the token can see the Page, without posting anything. */
export async function checkPage({ pageId, token, fetchImpl = fetch }) {
  const url = `${GRAPH}/${encodeURIComponent(pageId)}?fields=name&access_token=${encodeURIComponent(token)}`;
  const res = await fetchImpl(url);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.name) {
    throw new Error(`Facebook check failed: ${(data.error && data.error.message) || `HTTP ${res.status}`}`);
  }
  return data.name;
}

/* One hourly run. Returns a short line for the log. `alert` is called with
   a subject and text when something needs Shane's attention. */
export async function runHour({ env, store, now = new Date(), fetchImpl = fetch, alert = async () => {} }) {
  const pageId = env.FB_PAGE_ID;
  const token = env.FB_PAGE_TOKEN;
  if (!pageId || !token) return "off: add FB_PAGE_ID and FB_PAGE_TOKEN in Netlify";
  if (String(env.FB_POSTING || "").toLowerCase() === "off") return "off: FB_POSTING is off";

  const slot = easternNow(now);
  if (!isPostingHour(slot)) {
    // Outside posting hours (or a manual "Run now"): just check the token.
    const name = await checkPage({ pageId, token, fetchImpl });
    return `not a posting hour (${slot.weekday} ${slot.date} ${slot.hour}:00 ET); token OK for "${name}"`;
  }

  const key = `${slot.date}-${String(slot.hour).padStart(2, "0")}`;
  if (await store.get(key)) return `${key}: already posted`;

  let queue;
  try {
    queue = await loadQueue(slot.date, { site: env.SITE, fetchImpl });
  } catch (error) {
    await alert("Facebook posts: couldn't read today's queue", `${error.message}\n\nNo post went out at ${slot.hour}:00.`);
    throw error;
  }
  if (!queue) {
    if (slot.hour === FIRST_HOUR) {
      await alert("Facebook posts: nothing queued today", `There is no social/queue/${slot.date}.json, so no stories will post today.`);
    }
    return `${key}: no queue for ${slot.date}`;
  }
  const post = queue.posts.find((p) => p.hour === slot.hour);
  if (!post) return `${key}: nothing queued for this hour`;

  try {
    const id = await postToPage(post.message, { pageId, token, fetchImpl });
    await store.setJSON(key, { slug: post.slug, id, at: now.toISOString() });
    return `${key}: posted ${post.slug} (${id})`;
  } catch (error) {
    await alert(
      `Facebook post failed: ${post.slug}`,
      `The ${slot.hour}:00 post (${post.car}) didn't go out.\n\n${error.message}\n\n` +
        "If this says the token expired or was invalid, make a new Page token and update FB_PAGE_TOKEN in Netlify.",
    );
    throw error;
  }
}
