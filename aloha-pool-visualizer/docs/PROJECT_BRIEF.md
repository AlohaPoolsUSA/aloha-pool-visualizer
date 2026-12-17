# Aloha Yard Preview

Project brief for the public repo. Updated 2026-12-14 from the Dec 10 handoff, plus the launch decisions made that day.

Items marked UNVERIFIED were not confirmed by reading the code, the account, or a live test.

## 1. What it is

Aloha Yard Preview is a customer-facing web tool. A homeowner uploads a photo of their backyard, picks an Aloha product (pool, hot tub, or swim spa), and gets an AI-generated image of that product in their yard. The image stays blurred until a lead form is submitted. The visual is the hook. The business purpose is lead generation.

The product name is Aloha Yard Preview. Some code, the repo name, and the HubSpot `lead_source` value still say visualizer.

Who it is for: homeowners in Aloha's service area (AR, IL, KY, MO, MS, TN) shopping for a pool, hot tub, or swim spa. Sales staff review it before customers do.

How it fits on the site:

- alohapoolsusa.com runs on WordPress. The tool is a standalone app, not inside WordPress.
- The plan is to embed it with an iframe or a Custom HTML block, on a page such as `/pool-visualizer` or `/yard-preview`.
- NOT DONE: the WordPress embed. No page URL has been chosen.
- Aloha's existing estimators are the Stylish Cost Calculator plugin (Above Ground, Hot Tub, Inground, Semi-Inground). Yard Preview covers those product areas in one tool.

## 2. Technical architecture

- GitHub repo: `AlohaPoolsUSA/aloha-pool-visualizer`.
- Netlify project: `alohapoolsusa`. Production deploys from `main`.
- Live app: `https://alohapoolsusa.netlify.app`.
- No custom domain is set for the app. `alohapoolsusa.com` is the WordPress site.
- The app is one file, `aloha-pool-visualizer/index.html`. React, Babel, and Tailwind load from CDNs. There is no build step. Publish directory is the site folder (`.`).
- `lead-form.html` loads HubSpot's embed in an iframe. The parent page listens for a same-origin message when that form is submitted, then unlocks the preview.
- `lead-fields.js` writes hidden HubSpot fields and builds the Netlify fallback body.
- Image generation: `POST /.netlify/functions/generate-image` calls Gemini `gemini-3.1-flash-lite-image` (`generateContent`, response modalities text and image). If that answer has no image, it tries once more asking for an image only. The key is the Netlify env var `GEMINI_API_KEY`. It is not in the repo and not in the browser.
- Preview images: `POST /.netlify/functions/save-yard-preview` stores a JPEG in Netlify Blobs. `GET /yard-preview/<key>.jpg` serves one object. There is no list URL.
- Cleanup: `purge-yard-previews` is a scheduled function at 15 minutes past every hour, UTC. Scheduled functions run on published deploys only.
- Blob store: production uses the site-wide store `yard-previews`, so a saved image survives the next production deploy. Deploy previews, branch deploys, and local dev use the deploy-scoped store, so a preview test cannot read or delete production images or the production generation count.
- Env vars that functions can read are set in the Netlify UI or CLI, with the Functions scope. Values in `netlify.toml` are not available to functions.
- Allowed browser origins for `generate-image` and `save-yard-preview`:
  - `https://alohapoolsusa.netlify.app`
  - `https://deploy-preview-<n>--alohapoolsusa.netlify.app`
  - `https://<branch>--alohapoolsusa.netlify.app`
  - `https://alohapoolsusa.com`
  - `https://www.alohapoolsusa.com`
  - `http://localhost` and `http://127.0.0.1` (any port) for local dev
- Other checks on those POST endpoints: body cap 4.5 MB, decoded image cap 4 MB, mime types JPEG, PNG, and WebP (magic bytes must match), prompt cap 8,000 characters. Each IP is limited to 12 generate calls and 30 saves per 60 seconds. The function counts those requests and returns "Too many requests. Please wait and try again." Netlify's own rate limit is a higher backstop (30 per 60 seconds for generate, 90 per 60 seconds for saves) because it can take several seconds to start blocking. Client-facing errors are generic. Upstream text, stack traces, and key material are not returned.
- Monthly generation cap: successful `generate-image` calls are counted per calendar month in US Central (`America/Chicago`). The count is one blob per success under `usage/YYYY-MM/` in the same store as the images. `MONTHLY_GENERATION_CAP` sets the limit when it is a whole number. If it is unset or not a whole number, production allows 2,000 and every other context (deploy preview, branch deploy, local dev) allows 2. A preview has its own counter, so the tiny default stops a preview from spending the production image budget. When the cap is reached, the function returns: "Our design preview is taking a short break. Please contact us and a specialist will help you." The rest of the site, including the lead form, keeps working. The count is not increased when Gemini does not return an image.
- A separate Gemini quota cap belongs in the Google Cloud console. It is not in this repo. See the launch checklist.

Catalog data lives in one block near the top of `index.html`. `SHOW_PRICING` is false. Price numbers in the code are placeholders.

## 3. Product and lead flow

Steps: upload a photo, pick a product and options, generate an image.

- Photo upload accepts JPG, PNG, WebP, and HEIC. HEIC is converted to JPEG in the browser. Files over 25 MB are rejected. The photo is scaled so the long side is at most 1,600 px before it is sent to Gemini.
- Optional scale tool: two points and a real distance become a size hint in the prompt.
- Categories: Pool, Hot Tub, Swim Spa. Saunas were removed in Nov 2026.
- Pools: material (Gunite, Fiberglass, Vinyl Liner) and install type (Above Ground, Semi Inground, Inground). Only Vinyl Liner can be Above Ground or Semi Inground.
- Vinyl liner inground shapes come from Aloha's live inground estimator. Above ground models include Conquest, Buckingham, Panache, and Kodiak. Fiberglass is Latham and Thursday by shape and size tier. Hot tubs and swim spas are the models listed on alohapoolsusa.com.
- The generated image is blurred until the lead form is submitted. If generation fails, or the monthly cap is hit, the form still shows and the customer can send their info.
- If the lead cannot be saved, the image still unlocks. The screen says the contact info was not saved and includes a phone number to call. It does not promise a follow-up that will not happen.
- The image is labeled as a concept, subject to an on-site consultation, and the page says AI can make mistakes.

Lead handling:

- HubSpot portal `40117408`, region `na1`.
- Form "Aloha Yard Preview Lead Form", id `50091cd0-364a-45e2-9519-98835b56d989`.
- The embed script is HubSpot's. The iframe is sandboxed so a thank-you redirect cannot navigate the parent page.
- If the embed does not become ready within 8 seconds, the same fields go to the Netlify form `lead-capture`.

Fields (internal names):

- `firstname`, `lastname`, `email`, `phone`, `zip`
- `state_estimator` (AR, IL, KY, MO, MS, TN)
- `arkansas_counties`, `illinois_counties`, `kentucky_counties`, `missouri_counties`, `mississippi_counties`, `tennessee_counties` (one shows, based on state)
- `product_of_interest` (checkbox label such as New Inground Pool, New Above Ground Pool, New Semi-Inground Pool, New Hot Tub, New Swim Spa)
- `timeframe_to_purchase`
- `opt_in_sms` (unchecked by default)
- `lead_source` (hidden, value Visualizer)
- `yard_preview_selection` (single-line text, for example "Hot Tub: Caldera Geneva (7.42 ft x 7.42 ft)"). The app sets this. Confirmed working in HubSpot on 2026-12-14.
- `yard_preview_image` (single-line text, label "Yard Preview Image", an https link to the JPEG). This is the HubSpot contact property. The embed writes it only when the form already includes that field. If the form does not include it, the value is dropped and the lead still submits.

Phone is sent as `+1XXXXXXXXXX` from the fallback form. Dropdowns send the visible labels. HubSpot's internal option values are UNVERIFIED.

Image link behavior:

- The file is not uploaded to HubSpot. HubSpot embeds cannot take the image file.
- The JPEG is stored in Netlify Blobs and the link is written into `yard_preview_image` before submit, on both the HubSpot form and the Netlify fallback.
- The upload starts when the preview is ready, while the customer fills the form. The object is marked pending.
- When the lead submit message arrives, the page confirms the object. Confirm keeps it for 90 days.
- If the customer never submits, the pending object is deleted after 24 hours (sooner if someone requests it after that, and on the hourly cleanup).
- Target size is about 200 to 400 KB, JPEG. A very simple picture may be smaller.
- The URL key is 32 random bytes, base64url. Guessing it is not practical. Nothing lists the keys.
- If the upload fails, times out (about 8 to 12 seconds), or the field is missing, the lead is submitted without the link. The lead form does not wait forever and does not fail because of the image.

What should happen after a lead arrives is mostly NOT confirmed: contact created with `lead_source` Visualizer, selection on the contact and the deal, routing, and a new-lead notification. Netlify form email notification setup is UNVERIFIED. Test contacts land in the real pipeline, so do not submit a test lead from this app.

## 4. Decision log

- Gemini for images: `gemini-3.1-flash-lite-image`, the replacement for the deprecated `gemini-2.5-flash-image`. Image generation is billed. The monthly cost target is set by the owner. The Google Cloud trial credit does not cover Gemini API use. A failed first answer is retried once inside the same request. Only a successful image counts toward the monthly cap, and the retry does not take a second rate-limit slot.
- API key on the server: an early prototype had the key in the browser. It moved to a Netlify function before the first version was accepted.
- Gate at the result, not at entry: the customer tries the tool, then gives contact info to see the image.
- A failed lead save still unlocks the image. Losing the customer to a form hiccup is worse than an unrecorded lead. The message stays honest.
- Pricing hidden: leadership asked to pull pricing and focus on visual accuracy. The pricing code stays behind `SHOW_PRICING = false`.
- Saunas removed (Nov 2026). Indiana removed (Dec 10) because the Yard Preview form has no Indiana county field.
- Only products listed on alohapoolsusa.com. `product_of_interest` gets a checkbox label. The exact pick goes in `yard_preview_selection`, because `product_of_interest` cannot take free text.
- HubSpot embed, not a direct API submit (in place on main as of this brief). reCAPTCHA can stay on. The embed is the form of record. The Netlify form remains the fallback if the embed does not load.
- Light theme matched to alohapoolsusa.com. No em dashes in customer copy.
- 2026-12-14: Preview images are stored in Netlify Blobs as JPEG, about 200 to 400 KB, at an unguessable URL. Saved images auto-delete after 90 days. Images that were uploaded but never tied to a submitted lead auto-delete after 24 hours. The link is passed in the hidden field `yard_preview_image`. A missing field does not break submit.
- 2026-12-14: `generate-image` and the upload endpoint check origin, body size, image type, and prompt length, and use a per-IP rate limit. Errors shown to the browser are generic.
- 2026-12-14: Successful generations are capped per US Central calendar month. The env var is `MONTHLY_GENERATION_CAP`. Unset, production allows 2,000 and previews allow 2. The cap keeps image spend within the monthly cost target set by the owner.
- 2026-12-14: A saved lead confirms its preview image on both the HubSpot path and the Netlify fallback path. Confirm is retried a few times and does not block or fail the lead. Unconfirmed images still expire after 24 hours.
- 2026-12-17: The visit gallery key and the "lead already submitted" flag are stored in localStorage for 30 days, on one shared clock. Closing the tab or returning later on the same browser appends to the same gallery and does not show the lead form again. A sessionStorage value from the previous version is copied over once. After 30 days the visit starts over. Image saves allow 30 requests per IP per 60 seconds. Netlify's platform limit on that function is 90 per 60 seconds.

Abandoned earlier: rebuilding pricing from a price export, reading prices from the Stylish Cost Calculator plugin, joke package names, and the Tylo sauna list.

## 5. Launch checklist

- [ ] Confirm the Yard Preview HubSpot form includes a hidden field whose internal name is `yard_preview_image` (the contact property already exists). The embed does not create a missing field, so the link is omitted until that form field is present.
- [ ] In Google Cloud console, set a daily request quota on the Generative Language API for this Gemini project. That quota is the hard spend stop on Google's side. A budget alert email is not a cap. UNVERIFIED whether the quota is already set.
- [ ] Optional: set `MONTHLY_GENERATION_CAP` in Netlify (Functions scope) if 2,000 per month is not the right number. Do not put it in `netlify.toml`. Leave production unset to use 2,000. Leave deploy previews unset to use 2, or set a higher preview value if sales needs to generate more than two images on a preview. Changing it requires a new deploy.
- [ ] Do not merge to `main` or publish to production without an explicit yes. Preview first.
- [ ] Do not submit a real or test lead into the HubSpot form until someone who owns the CRM says to. Test contacts land in the live pipeline.
- [ ] WordPress embed on alohapoolsusa.com. Not started.
- [ ] Confirm Netlify form notifications for `lead-capture`, or accept that fallback leads are only visible in the Netlify dashboard. UNVERIFIED.
- [ ] Confirm lead routing and the new-lead notification inside HubSpot. UNVERIFIED.
- [ ] Reference photos for pool shapes, especially L shapes. Not built. Blocked on gathering real install photos.
- [ ] Production build later: replace the Tailwind CDN and in-browser Babel. Not this launch slice.

## 6. Known limits

- L-shaped pools often render as rectangles. Reference photos are the intended fix.
- Some hot tub and swim spa widths are missing, so the model guesses the size.
- In-browser Tailwind and Babel are fine for this prototype and are not a production build.
- Kodiak color is not confirmed. Swim spa widths on the site are incomplete. Fiberglass options are generic tiers.
- The monthly cap can overshoot by a few images if two requests finish at the same time. The Google Cloud quota is the backstop.
- The per-IP limit reads `x-nf-client-connection-ip` and counts every request that passed the origin check, before the body is validated. If that header is missing, those requests share one bucket. If the count cannot be recorded, the request is rejected. Netlify's higher platform limit can take about 10 seconds to start returning 429.
- The deploy preview cap is 2 while `MONTHLY_GENERATION_CAP` is unset. Review testing on 2026-12-14 used 1 of those 2.
- The scheduled cleanup does not run on deploy previews.
