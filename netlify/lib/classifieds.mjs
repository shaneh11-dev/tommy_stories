/* Reader Classifieds: cars for sale by Tommy Stories subscribers.

   Who can do what
   - Anyone can browse /classifieds/: a photo, the car, where it is, and the
     first line of its story.
   - Only subscribers can see a car's price and details (/classifieds/car/...)
     or post a car (/classifieds/post/). They "sign in" by typing the email
     they subscribed with at /classifieds/access/. If Stripe has an active,
     trialing or past-due subscription for that email (or it's on the
     CLASSIFIEDS_ALLOW list in Netlify, for people who pay by check or get
     Tommy Stories as a gift), the browser gets a signed cookie for 30 days.
     If not, they're sent to /join/.
   - A posted car is saved as "pending" and support@ gets an email with
     everything in it and a review link. Nothing shows on the site until
     someone opens that link and presses Approve. An approved car shows for
     60 days, then drops off on its own. The same review link removes it
     early (sold, or a problem).

   Where things live
   - Ads and their photos: the Netlify Blobs store "classifieds" (ads/<id>,
     photos/<id>/<n>). Never in this repository, which is public.
   - The key that signs cookies and review links: the Blobs store
     "classifieds-config", made on first use.
   - Daily counts of email checks per connection: "classifieds-limits".

   netlify/functions/classifieds-pages.mjs and classifieds-api.mjs are thin
   wrappers around handlePages() and handleApi() below, which take everything
   they need as arguments so they can be tested without Netlify. */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { HEAD, HEADER, FOOTER, SCRIPTS } from "./site-shell.mjs";

export const SUPPORT = "support@tommystories.com";
const ADDRESS = "Tommy Stories, 3151 Cape Horn Rd, Unit #2079, Red Lion, PA 17356";
export const RUN_DAYS = 60;
export const MAX_PHOTOS = 4;
const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];
const SESSION_DAYS = 30;
const ACCESS_DAILY_LIMIT = 30;
const DAY = 24 * 60 * 60 * 1000;
const COOKIE = "ts_reader";
const LIVE_SUBSCRIPTION = ["active", "trialing", "past_due"];
export const TITLE_OPTIONS = [
  "Clean title in my name",
  "Clean title, not yet in my name",
  "Salvage or rebuilt title",
  "No title (parts car or project)",
];
const STATES = ("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH " +
  "NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY").split(" ");

/* ---------- The signing key, cookies and review links ---------- */

export async function getSecret(config) {
  let secret = await config.get("secret");
  if (!secret) {
    await config.set("secret", randomBytes(32).toString("hex"));
    secret = await config.get("secret");
  }
  return secret;
}

function mac(secret, text) {
  return createHmac("sha256", secret).update(text).digest("base64url");
}

function sameText(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

export function sign(data, secret) {
  const body = Buffer.from(JSON.stringify(data)).toString("base64url");
  return `${body}.${mac(secret, body)}`;
}

export function unsign(token, secret, now = Date.now()) {
  const [body, signature] = String(token || "").split(".");
  if (!body || !signature || !sameText(signature, mac(secret, body))) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return data && data.x > now ? data : null;
  } catch {
    return null;
  }
}

export function sessionCookie(email, secret, now = Date.now()) {
  const token = sign({ e: email, x: now + SESSION_DAYS * DAY }, secret);
  return `${COOKIE}=${token}; Path=/; Max-Age=${SESSION_DAYS * 24 * 60 * 60}; HttpOnly; Secure; SameSite=Lax`;
}

export const SIGN_OUT_COOKIE = `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

export function readSession(req, secret, now = Date.now()) {
  const header = req.headers.get("cookie") || "";
  const match = header.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  const data = match && unsign(match[1], secret, now);
  return data && data.e ? { email: data.e } : null;
}

export function reviewSig(id, secret) {
  return mac(secret, `review:${id}`);
}

function validReviewSig(id, sig, secret) {
  return Boolean(id && sig) && sameText(sig, reviewSig(id, secret));
}

/* ---------- Is this email a subscriber? ---------- */

export async function checkSubscriber(email, { stripeKey, allowList = "", fetchImpl = fetch }) {
  const typed = String(email || "").trim();
  const wanted = typed.toLowerCase();
  if (!emailAddress(typed)) return { found: false, reason: "invalid" };

  const allowed = String(allowList).split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (allowed.includes(wanted)) return { found: true, via: "list" };
  if (!stripeKey) return { found: false, reason: "setup" };

  const ids = new Set();
  for (const value of new Set([typed, wanted])) {
    const list = await stripeGet(`/v1/customers?email=${encodeURIComponent(value)}&limit=20`, stripeKey, fetchImpl);
    (list.data || []).forEach((c) => ids.add(c.id));
  }
  if (!ids.size) {
    // Stripe's exact email filter cares about capital letters; search doesn't.
    const query = `email:'${wanted.replace(/'/g, "\\'")}'`;
    const found = await stripeGet(`/v1/customers/search?query=${encodeURIComponent(query)}&limit=20`, stripeKey, fetchImpl);
    (found.data || []).forEach((c) => ids.add(c.id));
  }
  for (const id of ids) {
    const subs = await stripeGet(`/v1/subscriptions?customer=${encodeURIComponent(id)}&status=all&limit=20`, stripeKey, fetchImpl);
    if ((subs.data || []).some((s) => LIVE_SUBSCRIPTION.includes(s.status))) return { found: true, via: "stripe" };
  }
  return { found: false, reason: "none" };
}

async function stripeGet(path, key, fetchImpl) {
  const response = await fetchImpl(`https://api.stripe.com${path}`, {
    headers: { Authorization: `Bearer ${key}` },
  });
  if (!response.ok) throw new Error(`Stripe answered ${response.status}`);
  return response.json();
}

export async function allowCheck(limits, who, now = Date.now()) {
  const key = `access/${new Date(now).toISOString().slice(0, 10)}/${who}`;
  const count = Number((await limits.get(key)) || 0);
  if (count >= ACCESS_DAILY_LIMIT) return false;
  await limits.set(key, String(count + 1));
  return true;
}

/* ---------- Ads ---------- */

export async function readAd(form, sellerEmail) {
  const errors = [];
  const text = (name, max) => plain(form.get(name), max);
  const first = plainName(form.get("first-name"), 30);
  const initial = plainName(form.get("last-initial"), 1).toUpperCase();
  const city = plainName(form.get("city"), 40);
  const state = text("state", 2).toUpperCase();
  const year = Number(text("year", 4));
  const make = text("make", 30);
  const model = text("model", 50);
  const price = Number(text("price", 12).replace(/[^\d]/g, ""));
  const title = text("title-status", 60);
  const story = paragraphs(form.get("story"), 2500);
  const phone = phoneNumber(form.get("phone"));
  const showEmail = form.get("show-email") === "yes";
  const showPhone = form.get("show-phone") === "yes" && Boolean(phone);
  const nextYear = new Date().getFullYear() + 1;

  if (!first) errors.push("Your first name");
  if (!city || !STATES.includes(state)) errors.push("Where the car is (city and state)");
  if (!(year >= 1900 && year <= nextYear)) errors.push("The car's year");
  if (!make) errors.push("The car's make");
  if (!model) errors.push("The car's model");
  if (!(price >= 1 && price <= 10000000)) errors.push("Your asking price");
  if (!TITLE_OPTIONS.includes(title)) errors.push("The title");
  if (story.length < 40) errors.push("The car's story (a few sentences at least)");
  if (!showEmail && !showPhone) errors.push("How buyers can reach you (email, phone or both)");
  if (form.get("agree") !== "yes") errors.push("Your agreement to the classifieds rules");

  const photos = [];
  for (let n = 1; n <= MAX_PHOTOS; n += 1) {
    const file = form.get(`photo-${n}`);
    if (!file || typeof file === "string" || !file.size) continue;
    if (!PHOTO_TYPES.includes(file.type) || file.size > PHOTO_MAX_BYTES) {
      errors.push(`Photo ${n} (a JPEG, PNG or WebP under 5 MB)`);
      continue;
    }
    photos.push({ type: file.type, bytes: await file.arrayBuffer() });
  }
  if (!photos.length) errors.push("At least one photo of the car");

  const slug = `${year}-${make}-${model}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  const ad = {
    id: `${slug}-${randomBytes(3).toString("hex")}`,
    status: "pending",
    createdAt: null,
    approvedAt: null,
    expiresAt: null,
    seller: { first, initial, email: sellerEmail, phone, showEmail, showPhone },
    car: {
      year, make, model, price,
      miles: text("miles", 30),
      engine: text("engine", 60),
      transmission: text("transmission", 60),
      color: text("color", 40),
      title,
    },
    place: { city, state },
    story,
    photos: photos.length,
  };
  return { ad, photos, errors };
}

export async function saveAd(store, ad, photos, now = Date.now()) {
  ad.createdAt = new Date(now).toISOString();
  for (let i = 0; i < photos.length; i += 1) {
    await store.set(`photos/${ad.id}/${i + 1}`, photos[i].bytes, { metadata: { type: photos[i].type } });
  }
  await store.setJSON(`ads/${ad.id}`, ad);
  return ad;
}

export async function getAd(store, id) {
  if (!/^[a-z0-9-]{3,60}$/.test(String(id || ""))) return null;
  return store.get(`ads/${id}`, { type: "json" });
}

export function isLive(ad, now = Date.now()) {
  return Boolean(ad && ad.status === "approved" && ad.expiresAt && Date.parse(ad.expiresAt) > now);
}

export async function liveAds(store, now = Date.now()) {
  const { blobs } = await store.list({ prefix: "ads/" });
  const ads = [];
  for (const blob of blobs) {
    const ad = await store.get(blob.key, { type: "json" });
    if (isLive(ad, now)) ads.push(ad);
  }
  return ads.sort((a, b) => Date.parse(b.approvedAt) - Date.parse(a.approvedAt));
}

export async function reviewAd(store, ad, action, now = Date.now()) {
  if (action === "approve" && ad.status === "pending") {
    ad.status = "approved";
    ad.approvedAt = new Date(now).toISOString();
    ad.expiresAt = new Date(now + RUN_DAYS * DAY).toISOString();
  } else if (action === "reject" && ad.status === "pending") {
    ad.status = "rejected";
  } else if (action === "remove" && ad.status === "approved") {
    ad.status = "removed";
  } else {
    return false;
  }
  ad.reviewedAt = new Date(now).toISOString();
  await store.setJSON(`ads/${ad.id}`, ad);
  return true;
}

/* Once a day (netlify/functions/classifieds-cleanup.mjs): deletes ads, and
   their photos, 30 days after they end, are rejected or are taken down (the
   Privacy page promises within 90), and yesterday's email-check counts. */
export async function cleanup(store, limits, now = Date.now()) {
  let deleted = 0;
  const { blobs } = await store.list({ prefix: "ads/" });
  for (const blob of blobs) {
    const ad = await store.get(blob.key, { type: "json" });
    if (!ad) continue;
    const ended = ad.status === "approved" ? Date.parse(ad.expiresAt) : Date.parse(ad.reviewedAt || "");
    if (ad.status === "pending" || !(ended + 30 * DAY < now)) continue;
    for (let n = 1; n <= MAX_PHOTOS; n += 1) await store.delete(`photos/${ad.id}/${n}`);
    await store.delete(blob.key);
    deleted += 1;
  }
  const today = new Date(now).toISOString().slice(0, 10);
  const { blobs: counts } = await limits.list({ prefix: "access/" });
  for (const blob of counts) {
    if (blob.key.slice(7, 17) < today) await limits.delete(blob.key);
  }
  return deleted;
}

/* ---------- Requests ---------- */

/* GET pages under /classifieds/. ctx: { store, secret, now, site } */
export async function handlePages(req, ctx) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const session = readSession(req, ctx.secret, ctx.now);
  const now = ctx.now ?? Date.now();

  if (path === "/classifieds") {
    return page({
      title: "Reader Classifieds",
      description: "Cars for sale by Tommy Stories subscribers, each with the story behind it.",
      body: gridPage(await liveAds(ctx.store, now), session),
      index: true,
    });
  }

  if (path === "/classifieds/access") {
    const next = safeNext(url.searchParams.get("next"));
    if (session) return redirect(next);
    return page({ title: "Reader Classifieds are for subscribers", body: accessPage(next, url.searchParams.get("error")) });
  }

  if (path === "/classifieds/post") {
    if (url.searchParams.get("sent") === "1") return page({ title: "Thank you", body: sentPage() });
    if (!session) return redirect(`/classifieds/access/?next=${encodeURIComponent("/classifieds/post/")}`);
    return page({ title: "Post your car", body: postPage(session.email) });
  }

  const car = path.match(/^\/classifieds\/car\/([a-z0-9-]+)$/);
  if (car) {
    if (!session) return redirect(`/classifieds/access/?next=${encodeURIComponent(`/classifieds/car/${car[1]}/`)}`);
    const ad = await getAd(ctx.store, car[1]);
    if (!isLive(ad, now)) return page({ title: "No longer listed", body: gonePage(), status: 404 });
    return page({ title: `${carName(ad)} for sale`, body: carPage(ad, { session, now }) });
  }

  const photo = path.match(/^\/classifieds\/photo\/([a-z0-9-]+)\/([1-9])$/);
  if (photo) {
    const ad = await getAd(ctx.store, photo[1]);
    const admin = ad && validReviewSig(ad.id, url.searchParams.get("sig"), ctx.secret);
    if (!ad || (!isLive(ad, now) && !admin)) return new Response("Not found", { status: 404 });
    const found = await ctx.store.getWithMetadata(`photos/${ad.id}/${photo[2]}`, { type: "arrayBuffer" });
    if (!found) return new Response("Not found", { status: 404 });
    return new Response(found.data, {
      headers: {
        "content-type": PHOTO_TYPES.includes(found.metadata?.type) ? found.metadata.type : "image/jpeg",
        "cache-control": admin ? "private, no-store" : "public, max-age=3600",
      },
    });
  }

  return page({ title: "Page not found", body: gonePage("That page isn't here."), status: 404 });
}

/* Everything under /api/classifieds/.
   ctx: { store, limits, secret, stripeKey, allowList, send, fetchImpl, now, site, ip } */
export async function handleApi(req, ctx) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "");
  const now = ctx.now ?? Date.now();
  const site = String(ctx.site || "https://tommystories.com").replace(/\/+$/, "");

  if (path === "/api/classifieds/access" && req.method === "POST") {
    const form = await req.formData();
    const next = safeNext(form.get("next"));
    const back = (error) => redirect(`/classifieds/access/?next=${encodeURIComponent(next)}&error=${error}`);
    const email = String(form.get("email") || "").trim();
    if (!emailAddress(email)) return back("invalid");
    const who = createHash("sha256").update(String(ctx.ip || "unknown")).digest("hex").slice(0, 32);
    if (!(await allowCheck(ctx.limits, who, now))) return back("busy");
    let result;
    try {
      result = await checkSubscriber(email, ctx);
    } catch (error) {
      console.error(`Classifieds email check failed: ${error.message}`);
      return back("unavailable");
    }
    if (result.reason === "setup") return back("unavailable");
    if (!result.found) return redirect("/join/?classifieds=not-found");
    return redirect(next, { "set-cookie": sessionCookie(email.toLowerCase(), ctx.secret, now) });
  }

  if (path === "/api/classifieds/signout" && req.method === "POST") {
    return redirect("/classifieds/", { "set-cookie": SIGN_OUT_COOKIE });
  }

  if (path === "/api/classifieds/submit" && req.method === "POST") {
    const session = readSession(req, ctx.secret, now);
    if (!session) return redirect(`/classifieds/access/?next=${encodeURIComponent("/classifieds/post/")}`);
    let form;
    try {
      form = await req.formData();
    } catch {
      return page({ title: "That didn't go through", body: problemPage(["The form couldn't be read. If you added large photos, try fewer or smaller ones."]), status: 400 });
    }
    if (String(form.get("company") || "").trim()) return redirect("/classifieds/post/?sent=1");
    const { ad, photos, errors } = await readAd(form, session.email);
    if (errors.length) return page({ title: "A few things are missing", body: problemPage(errors), status: 400 });
    await saveAd(ctx.store, ad, photos, now);
    const sig = reviewSig(ad.id, ctx.secret);
    if (ctx.send) {
      for (const message of [adminNotice(ad, site, sig), sellerReceived(ad)]) {
        try {
          await ctx.send(message);
        } catch (error) {
          console.error(`Classifieds email failed (${message.subject}): ${error.message}`);
        }
      }
    } else {
      console.log(`Classified ad ${ad.id} saved; emails are off (add SMTP_USER and SMTP_PASS). Review: ${reviewUrl(site, ad.id, sig)}`);
    }
    return redirect("/classifieds/post/?sent=1");
  }

  if (path === "/api/classifieds/review") {
    const source = req.method === "POST" ? await req.formData() : url.searchParams;
    const id = String(source.get("id") || "");
    const sig = String(source.get("sig") || "");
    const ad = await getAd(ctx.store, id);
    if (!ad || !validReviewSig(id, sig, ctx.secret)) {
      return page({ title: "That review link didn't work", body: gonePage("Check that the whole link from the email was copied."), status: 403 });
    }
    let done = "";
    if (req.method === "POST") {
      const action = String(source.get("action") || "");
      if (await reviewAd(ctx.store, ad, action, now)) {
        done = { approve: "Approved. It's live now.", reject: "Rejected. It won't be posted.", remove: "Removed from the site." }[action];
        if (action === "approve" && ctx.send) {
          try {
            await ctx.send(sellerLive(ad, site));
          } catch (error) {
            console.error(`Classifieds email failed (live notice): ${error.message}`);
          }
        }
      }
    }
    return page({ title: `Review: ${carName(ad)}`, body: reviewPage(ad, sig, done, now) });
  }

  return new Response("Not found", { status: 404 });
}

/* ---------- Pages ---------- */

function page({ title, body, description = "", status = 200, index = false, headers = {} }) {
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
${HEAD}
  <title>${esc(title)} | Tommy Stories</title>
${description ? `  <meta name="description" content="${esc(description)}">\n` : ""}${index ? "" : '  <meta name="robots" content="noindex">\n'}</head>
<body>
${HEADER}
  <main id="main">
${body}
  </main>
${FOOTER}
${SCRIPTS}
  <script src="/assets/classifieds.js?v=20261129" defer></script>
</body>
</html>
`;
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

function redirect(to, headers = {}) {
  return new Response(null, { status: 303, headers: { location: to, "cache-control": "no-store", ...headers } });
}

function safeNext(value) {
  const next = String(value || "");
  return /^\/classifieds\/(?:post|car\/[a-z0-9-]+)\/$/.test(next) ? next : "/classifieds/";
}

const NOTICE = "You must be a subscriber to post a car for sale or view vehicle details.";

function gridPage(ads, session) {
  const cards = ads.map((ad) => card(ad, session)).join("\n");
  return `    <section class="page-intro">
      <div class="wrap">
        <h1>Reader Classifieds</h1>
        <p class="lead">Cars for sale by Tommy Stories subscribers, each with the story behind it.</p>
      </div>
    </section>
    <section class="section">
      <div class="wrap">
        <div class="ad-post">
          <div>
            <h2>Selling a car?</h2>
            <p><strong>${NOTICE}</strong> Your ad runs for ${RUN_DAYS} days, with photos and the car's story.</p>
          </div>
          <div class="ad-post-actions">
            <a class="button button--primary" href="/classifieds/post/">Post my car</a>
            ${session ? signOut(session) : '<a class="ad-post-link" href="/join/">Not a subscriber yet? Subscribe</a>'}
          </div>
        </div>
${ads.length ? `        <ul class="ad-grid">\n${cards}\n        </ul>` : `        <div class="ad-empty">
          <h2>No cars listed yet</h2>
          <p>Subscribers, be the first: post your car with its story, and fellow readers will see it here.</p>
        </div>`}
        <p class="ad-small">Tommy Stories doesn't take part in any sale. Buyers and sellers deal with each other directly. <a href="/terms/#classifieds">Reader Classifieds rules</a></p>
      </div>
    </section>`;
}

function signOut(session) {
  return `<form class="ad-signed-in" method="POST" action="/api/classifieds/signout">
              <span>Signed in as ${esc(session.email)}.</span> <button type="submit" class="link-button">Sign out</button>
            </form>`;
}

function card(ad, session) {
  const firstLine = ad.story.split("\n")[0];
  const teaser = firstLine.length > 120 ? `${firstLine.slice(0, 117).replace(/\s+\S*$/, "")}...` : firstLine;
  return `          <li class="ad-card">
            <a href="/classifieds/car/${ad.id}/">
              <img class="ad-photo" src="/classifieds/photo/${ad.id}/1" alt="${esc(carName(ad))}" loading="lazy">
              <span class="ad-body">
                <span class="ad-title">${esc(carName(ad))}</span>
                <span class="ad-meta">${session ? `<strong>${money(ad.car.price)}</strong> · ` : ""}${esc(ad.place.city)}, ${ad.place.state}</span>
                <span class="ad-line">“${esc(teaser)}”</span>
                <span class="ad-more">${session ? "See details" : "Price and details for subscribers"}</span>
              </span>
            </a>
          </li>`;
}

function accessPage(next, error) {
  const messages = {
    invalid: "That doesn't look like an email address. Please check it and try again.",
    busy: "There have been a lot of tries from this connection today. Please try again tomorrow, or email us.",
    unavailable: "We couldn't check your subscription just now. Please try again in a few minutes.",
  };
  const message = messages[error];
  return `    <section class="section">
      <div class="wrap prose">
        <h1>Reader Classifieds are for subscribers</h1>
        <p class="lead">${NOTICE}</p>
        <p>Enter the email address you used when you subscribed, and we'll check it.</p>
${message ? `        <p class="form-error" role="alert">${message}</p>\n` : ""}        <form class="form ad-access" method="POST" action="/api/classifieds/access">
          <input type="hidden" name="next" value="${esc(next)}">
          <div class="field">
            <label for="access-email">Your email address</label>
            <input type="email" id="access-email" name="email" autocomplete="email" required>
          </div>
          <button class="button button--primary" type="submit">Continue</button>
        </form>
        <p>Not a subscriber yet? <a href="/join/">Subscribe</a> to post your car and see every car's price and details.</p>
        <p class="ad-small">Paid by check, or got Tommy Stories as a gift? Email <a href="mailto:${SUPPORT}">${SUPPORT}</a> and we'll add you.</p>
      </div>
    </section>`;
}

function postPage(email) {
  const states = STATES.map((s) => `<option>${s}</option>`).join("");
  const titles = TITLE_OPTIONS.map((t) => `<option>${esc(t)}</option>`).join("");
  const photoFields = Array.from({ length: MAX_PHOTOS }, (_, i) => `
              <div class="field">
                <label for="photo-${i + 1}">Photo ${i + 1}${i === 0 ? " (required)" : ""}</label>
                <input type="file" id="photo-${i + 1}" name="photo-${i + 1}" accept="image/jpeg,image/png,image/webp" data-shrink${i === 0 ? " required" : ""}>
              </div>`).join("");
  return `    <section class="section">
      <div class="wrap prose">
        <h1>Post your car</h1>
        <p class="lead">Tell fellow readers about your car and the story behind it. We read every ad before it goes up, usually within two business days, and email you when it's live. It runs for ${RUN_DAYS} days.</p>
        <p class="ad-small">Signed in as ${esc(email)}. We'll email you at this address about your ad.</p>
        <form class="form ad-form" method="POST" action="/api/classifieds/submit" enctype="multipart/form-data">
          <p class="honeypot" aria-hidden="true"><label>Leave this field empty <input type="text" name="company" tabindex="-1" autocomplete="off"></label></p>

          <fieldset class="field">
            <legend>The car</legend>
            <div class="field-row">
              <div class="field"><label for="year">Year</label><input type="text" id="year" name="year" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" required></div>
              <div class="field"><label for="make">Make</label><input type="text" id="make" name="make" maxlength="30" placeholder="Ford" required></div>
            </div>
            <div class="field"><label for="model">Model</label><input type="text" id="model" name="model" maxlength="50" placeholder="Mustang Coupe" required></div>
            <div class="field-row">
              <div class="field"><label for="price">Asking price ($)</label><input type="text" id="price" name="price" inputmode="numeric" maxlength="12" placeholder="24,500" required></div>
              <div class="field"><label for="miles">Miles</label><input type="text" id="miles" name="miles" maxlength="30" placeholder="68,000"></div>
            </div>
            <div class="field-row">
              <div class="field"><label for="engine">Engine</label><input type="text" id="engine" name="engine" maxlength="60" placeholder="289 V8"></div>
              <div class="field"><label for="transmission">Transmission</label><input type="text" id="transmission" name="transmission" maxlength="60" placeholder="3-speed manual"></div>
            </div>
            <div class="field-row">
              <div class="field"><label for="color">Color</label><input type="text" id="color" name="color" maxlength="40"></div>
              <div class="field"><label for="title-status">Title</label><select id="title-status" name="title-status" required><option value="">Choose</option>${titles}</select></div>
            </div>
          </fieldset>

          <fieldset class="field">
            <legend>Where it is</legend>
            <div class="field-row">
              <div class="field"><label for="city">City</label><input type="text" id="city" name="city" maxlength="40" autocomplete="address-level2" required></div>
              <div class="field"><label for="state">State</label><select id="state" name="state" autocomplete="address-level1" required><option value="">Choose</option>${states}</select></div>
            </div>
          </fieldset>

          <div class="field">
            <label for="story">The car's story</label>
            <p class="hint" id="story-hint">Who bought it, where it's been, what it's meant to your family, and why you're selling. This is what makes Reader Classifieds different. Then anything a buyer should know about its condition.</p>
            <textarea id="story" name="story" rows="9" maxlength="2500" aria-describedby="story-hint" required></textarea>
          </div>

          <fieldset class="field">
            <legend>Photos</legend>
            <p class="hint">Up to ${MAX_PHOTOS}, taken by you. The first one shows on the Reader Classifieds page. Phone photos are fine; we shrink large ones before they're sent.</p>
            <div class="photo-fields">${photoFields}
            </div>
          </fieldset>

          <fieldset class="field">
            <legend>How buyers reach you</legend>
            <p class="hint">Only signed-in subscribers see these. Choose at least one.</p>
            <div class="field-row">
              <div class="field"><label for="first-name">First name</label><input type="text" id="first-name" name="first-name" maxlength="30" autocomplete="given-name" required></div>
              <div class="field"><label for="last-initial">Last initial</label><input type="text" id="last-initial" name="last-initial" maxlength="1" autocomplete="off"></div>
            </div>
            <label class="checkbox"><input type="checkbox" name="show-email" value="yes" checked> <span>Show my email (${esc(email)})</span></label>
            <div class="field"><label for="phone">Phone (optional)</label><input id="phone" name="phone" type="tel" autocomplete="tel" maxlength="20"></div>
            <label class="checkbox"><input type="checkbox" name="show-phone" value="yes"> <span>Show my phone number</span></label>
          </fieldset>

          <label class="checkbox"><input type="checkbox" name="agree" value="yes" required> <span>This is my own car to sell, the photos are mine, and I agree to the <a href="/terms/#classifieds">Reader Classifieds rules</a>. (Required)</span></label>

          <button class="button button--primary" type="submit" data-submit>Send my ad for review</button>
        </form>
      </div>
    </section>`;
}

function sentPage() {
  return `    <section class="section">
      <div class="wrap prose">
        <h1>Thank you. We got your ad.</h1>
        <p class="lead">We read every ad before it goes up, usually within two business days. We'll email you as soon as your car is live in Reader Classifieds.</p>
        <p>Questions, or something to fix? Email <a href="mailto:${SUPPORT}">${SUPPORT}</a>.</p>
        <div class="actions"><a class="button button--secondary" href="/classifieds/">Back to Reader Classifieds</a></div>
      </div>
    </section>`;
}

function problemPage(errors) {
  return `    <section class="section">
      <div class="wrap prose">
        <h1>A few things are missing</h1>
        <p>Please go back and check:</p>
        <ul>${errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>
        <p><a class="button button--primary" href="javascript:history.back()">Go back to your ad</a></p>
      </div>
    </section>`;
}

function gonePage(line = "This car's ad has ended, or it was taken down. It may have sold.") {
  return `    <section class="section">
      <div class="wrap prose">
        <h1>No longer listed</h1>
        <p>${esc(line)}</p>
        <p><a href="/classifieds/">See the cars for sale in Reader Classifieds</a></p>
      </div>
    </section>`;
}

function carPage(ad, { now, admin = false, sig = "" }) {
  const photoUrl = (n) => `/classifieds/photo/${ad.id}/${n}${admin ? `?sig=${encodeURIComponent(sig)}` : ""}`;
  const thumbs = Array.from({ length: ad.photos }, (_, i) => i + 1).slice(1)
    .map((n) => `<li><a href="${photoUrl(n)}"><img src="${photoUrl(n)}" alt="Photo ${n} of the ${esc(carName(ad))}" loading="lazy"></a></li>`).join("");
  const facts = [
    ["Miles", ad.car.miles], ["Engine", ad.car.engine], ["Transmission", ad.car.transmission],
    ["Color", ad.car.color], ["Title", ad.car.title],
  ].filter(([, v]) => v).map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join("");
  const seller = `${esc(ad.seller.first)}${ad.seller.initial ? ` ${esc(ad.seller.initial)}.` : ""}`;
  const contact = [
    ad.seller.showPhone ? `<li>Call or text: <a href="tel:${ad.seller.phone.replace(/[^\d+]/g, "")}">${esc(ad.seller.phone)}</a></li>` : "",
    ad.seller.showEmail ? `<li>Email: <a href="mailto:${esc(ad.seller.email)}?subject=${encodeURIComponent(`Your ${carName(ad)} in Reader Classifieds`)}">${esc(ad.seller.email)}</a></li>` : "",
  ].join("");
  const dates = ad.approvedAt
    ? `Listed ${shortDate(ad.approvedAt)} · Runs until ${shortDate(ad.expiresAt)}`
    : "Not posted yet";
  return `    <section class="section ad-listing">
      <div class="wrap">
        <p class="ad-crumb"><a href="/classifieds/">Reader Classifieds</a> <span aria-hidden="true">›</span> ${esc(carName(ad))}</p>
        <div class="ad-listing-grid">
          <div class="ad-gallery">
            <a href="${photoUrl(1)}"><img class="ad-photo" src="${photoUrl(1)}" alt="${esc(carName(ad))}"></a>
${thumbs ? `            <ul class="ad-thumbs">${thumbs}</ul>\n` : ""}          </div>
          <div class="ad-details">
            <h1>${esc(carName(ad))}</h1>
            <p class="ad-price">${money(ad.car.price)}</p>
            <p class="ad-where">${esc(ad.place.city)}, ${ad.place.state} · ${dates}</p>
            ${facts ? `<dl class="ad-facts">${facts}</dl>` : ""}
            <div class="ad-contact">
              <h2>Contact ${seller}</h2>
              <ul>${contact}</ul>
              <p>Mention you saw it in Tommy Stories.</p>
            </div>
          </div>
        </div>
        <div class="ad-story">
          <h2>The story behind this car</h2>
          ${ad.story.split("\n").map((p) => `<p>${esc(p)}</p>`).join("\n          ")}
        </div>
        <aside class="ad-safety">
          <h2>Buying safely</h2>
          <ul class="check-list">
            <li>See the car in person before you pay anything.</li>
            <li>Never wire money or pay with gift cards.</li>
            <li>Check that the title matches the seller's name.</li>
          </ul>
        </aside>
      </div>
    </section>`;
}

function reviewPage(ad, sig, done, now) {
  const buttons = {
    pending: [["approve", "Approve and post it", "button--primary"], ["reject", "Reject", "button--secondary"]],
    approved: [["remove", "Take it down (sold or a problem)", "button--secondary"]],
  }[ad.status] || [];
  const state = {
    pending: "Waiting for review. Nothing shows on the site yet.",
    approved: isLive(ad, now) ? `Live on the site until ${shortDate(ad.expiresAt)}.` : "Approved, but its 60 days are up.",
    rejected: "Rejected. It was never posted.",
    removed: "Taken down.",
  }[ad.status];
  return `    <section class="section ad-review">
      <div class="wrap">
        <h1>Review a classified ad</h1>
${done ? `        <p class="ad-review-done" role="status">${esc(done)}</p>\n` : ""}        <p><strong>Status:</strong> ${esc(state)}</p>
        <p><strong>Seller:</strong> ${esc(ad.seller.first)} ${esc(ad.seller.initial)} · ${esc(ad.seller.email)}${ad.seller.phone ? ` · ${esc(ad.seller.phone)}` : ""} · sent ${shortDate(ad.createdAt)}</p>
        <p class="ad-small">Before approving: does it read like a real private sale, are the photos of a car (not taken from another website), and is the price sensible? When in doubt, reply to the seller first.</p>
        <div class="ad-review-actions">
${buttons.map(([action, label, style]) => `          <form method="POST" action="/api/classifieds/review">
            <input type="hidden" name="id" value="${ad.id}"><input type="hidden" name="sig" value="${esc(sig)}"><input type="hidden" name="action" value="${action}">
            <button class="button ${style}" type="submit">${label}</button>
          </form>`).join("\n")}
        </div>
        <hr>
      </div>
    </section>
${carPage(ad, { now, admin: true, sig })}`;
}

/* ---------- Emails ---------- */

export function reviewUrl(site, id, sig) {
  return `${site}/api/classifieds/review?id=${encodeURIComponent(id)}&sig=${encodeURIComponent(sig)}`;
}

function adminNotice(ad, site, sig) {
  const link = reviewUrl(site, ad.id, sig);
  const lines = [
    `${ad.seller.first} ${ad.seller.initial} (${ad.seller.email}) sent a car for Reader Classifieds. Nothing is on the site until you approve it.`,
    "",
    `Review it (photos, then Approve or Reject): ${link}`,
    "",
    `Car: ${carName(ad)}`,
    `Price: ${money(ad.car.price)}`,
    `Where: ${ad.place.city}, ${ad.place.state}`,
    `Miles: ${ad.car.miles || "-"}  Engine: ${ad.car.engine || "-"}  Transmission: ${ad.car.transmission || "-"}  Color: ${ad.car.color || "-"}`,
    `Title: ${ad.car.title}`,
    `Photos: ${ad.photos}`,
    `Show email: ${ad.seller.showEmail ? "yes" : "no"}  Phone: ${ad.seller.phone || "-"} (show: ${ad.seller.showPhone ? "yes" : "no"})`,
    "",
    "The story:",
    ad.story,
  ];
  const text = lines.join("\n");
  const html = frame(`<p style="margin:0 0 16px">${esc(lines[0])}</p>
<p style="margin:0 0 20px"><a href="${esc(link)}" style="display:inline-block;padding:12px 20px;background:#004185;color:#ffffff;font-weight:bold;text-decoration:none;border-radius:6px">Review this ad</a></p>
<p style="margin:0 0 16px">${lines.slice(4, 11).map(esc).join("<br>")}</p>
<p style="margin:0 0 8px;font-weight:bold">The story</p>
${ad.story.split("\n").map((p) => `<p style="margin:0 0 12px">${esc(p)}</p>`).join("\n")}`,
  "Reply to this email to write to the seller.");
  return { to: SUPPORT, replyTo: ad.seller.email, subject: `Classified ad to review: ${carName(ad)}`, text, html };
}

function sellerReceived(ad) {
  const text = [
    `Hi ${ad.seller.first},`,
    "",
    `Thank you for sending your ${carName(ad)} to Reader Classifieds. We read every ad before it goes up, usually within two business days, and we'll email you as soon as it's live. It will run for ${RUN_DAYS} days.`,
    "",
    "If you need to change anything, just reply to this email.",
    "",
    "Warmly,",
    "The Tommy Stories Family",
    "",
    ADDRESS,
  ].join("\n");
  const html = frame(`<p style="margin:0 0 16px">Hi ${esc(ad.seller.first)},</p>
<p style="margin:0 0 16px">Thank you for sending your ${esc(carName(ad))} to Reader Classifieds. We read every ad before it goes up, usually within two business days, and we'll email you as soon as it's live. It will run for ${RUN_DAYS} days.</p>
<p style="margin:0 0 16px">If you need to change anything, just reply to this email.</p>
<p style="margin:0 0 8px">Warmly,<br>The Tommy Stories Family</p>`, esc(ADDRESS));
  return { to: ad.seller.email, replyTo: SUPPORT, subject: "We got your classified ad", text, html };
}

function sellerLive(ad, site) {
  const link = `${site}/classifieds/car/${ad.id}/`;
  const text = [
    `Hi ${ad.seller.first},`,
    "",
    `Your ${carName(ad)} is live in Reader Classifieds:`,
    link,
    "",
    `It runs until ${shortDate(ad.expiresAt)}. When it sells, or if you'd like it taken down, just reply to this email.`,
    "",
    "Good luck with the sale.",
    "The Tommy Stories Family",
    "",
    ADDRESS,
  ].join("\n");
  const html = frame(`<p style="margin:0 0 16px">Hi ${esc(ad.seller.first)},</p>
<p style="margin:0 0 16px">Your ${esc(carName(ad))} is live in Reader Classifieds.</p>
<p style="margin:0 0 20px"><a href="${esc(link)}" style="display:inline-block;padding:12px 20px;background:#004185;color:#ffffff;font-weight:bold;text-decoration:none;border-radius:6px">See your ad</a></p>
<p style="margin:0 0 16px">It runs until ${shortDate(ad.expiresAt)}. When it sells, or if you'd like it taken down, just reply to this email.</p>
<p style="margin:0 0 8px">Good luck with the sale.<br>The Tommy Stories Family</p>`, esc(ADDRESS));
  return { to: ad.seller.email, replyTo: SUPPORT, subject: `Your ${carName(ad)} is live in Reader Classifieds`, text, html };
}

function frame(body, footer) {
  return `<!doctype html>
<html lang="en">
<body style="margin:0;padding:24px 12px;background:#F2F5FA">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border-top:6px solid #004185;padding:28px 28px 20px;font-family:Georgia,'Times New Roman',serif;font-size:18px;line-height:1.6;color:#16223A">
<p style="margin:0 0 20px;font-size:26px;font-weight:bold;color:#004185">Tommy <span style="font-style:italic;color:#A8833B">Stories</span></p>
${body.trim()}
<p style="margin:16px 0 0;padding-top:14px;border-top:1px solid #D3DCE8;font-size:14px;line-height:1.5;color:#4A5568">${footer}</p>
</div>
</body>
</html>`;
}

/* ---------- Helpers ---------- */

export function carName(ad) {
  return `${ad.car.year} ${ad.car.make} ${ad.car.model}`;
}

function money(n) {
  return `$${Number(n).toLocaleString("en-US")}`;
}

function shortDate(iso) {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" });
}

function plain(value, max) {
  return String(value ?? "")
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f<>]/g, " ")
    .replace(/(?:https?:\/\/|www\.)\S*/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}

function paragraphs(value, max) {
  return String(value ?? "")
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/(?:https?:\/\/|www\.)\S*/gi, "")
    .replace(/[<>\u0000-\u0009\u000b-\u001f\u007f]/g, " ")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, max)
    .trim();
}

function plainName(value, max) {
  return String(value ?? "")
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}' .\-]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}

function phoneNumber(value) {
  const digits = String(value ?? "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  if (digits.length !== 10) return "";
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

export function emailAddress(value) {
  const address = String(value || "").trim();
  if (address.length > 254) return "";
  return /^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+\.[A-Za-z]{2,}$/.test(address) ? address : "";
}

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
