# Aloha Pools Visualizer

AI-powered backyard pool visualizer and price estimator, built for Aloha Pools & Spas.

## What's in this project

- `index.html`: the whole frontend app (photo upload, catalog, pricing, AI preview)
- `netlify/functions/generate-image.js`: a backend function that calls the Gemini API. This is what keeps the API key secret from anyone visiting the site. It also stores the preview image for the lead form.
- `netlify.toml`: tells Netlify how to build and run this project

## Editing the catalog

All pool models, sizes, prices, decking, and add-ons live in one clearly-labeled block near the top of `index.html`, inside `const PRODUCTS = [ ... ]`. Send the file to Claude any time you need the catalog updated, or edit it directly if you're comfortable with it.

## Deploying this to Netlify (one-time setup)

1. **Push this folder to GitHub.** If you're not comfortable with git commands, GitHub's website lets you drag-and-drop upload files into a new repository directly, no command line needed.

2. **In Netlify, click "Add new site" → "Import an existing project"** and connect it to the GitHub repo you just created. Netlify will detect `netlify.toml` automatically and configure the build for you. No build command is needed, this is a static site with a function attached.

3. **Add your Gemini API key as an environment variable.** In the Netlify site dashboard: Site configuration → Environment variables → Add a variable.
   - Key: `GEMINI_API_KEY`
   - Value: your actual key from aistudio.google.com
   
   This is the step that makes the key secure: it lives only on Netlify's servers, never in the code, never in the browser.

4. **Deploy.** Netlify will build and give you a live URL (something like `aloha-pool-visualizer.netlify.app`). You can add a custom domain or subdomain later from the same dashboard.

5. **Test it.** Open the live URL, upload a photo, pick a pool, and generate a preview. If something goes wrong, check Netlify's function logs (Functions tab in the dashboard) for the actual error message.

## Embedding this into the main Aloha Pools WordPress site

Once it's live on a Netlify URL, embed it into a WordPress page using an iframe or a "Custom HTML" block pointing at that URL. Visually it'll look like part of the main site, nobody sees the Netlify URL unless they look for it.

## Yard preview images

When a preview is generated, that image is saved and the lead form receives a public link in the hidden HubSpot field `yard_preview_image`. Sales can open the link and see the same image the homeowner saw.

- A saved link looks like `https://alohapoolsusa.netlify.app/yard-preview/2028-06-13/` followed by a 43 character id.
- The id is 32 random bytes. It is not based on the homeowner's name, email, phone, or photo.
- Images are kept for 18 months (548 days), through the end of the expiry date in the link. Opening a link after that removes the image. A daily cleanup at 08:00 UTC (3:00 AM EST, 4:00 AM EDT) also deletes expired images. That job runs on the production deploy only.
- If the save fails, runs out of time, or there is no image because generation failed, the lead form still submits and the image field is left off.
- Only images from our own preview function are stored. The file must be a PNG, JPEG, or WebP, and it must be 4 MB or smaller.
- Deploy previews and local dev store images in a deploy-scoped store, separate from production, so a preview cannot overwrite a live link.

## Known limitations (as of this build)

- Pricing throughout is placeholder data until Aloha's real price list is loaded in.
- Six add-on packages (Badge of Honor, Big Chill, Stadium, Hoosier Daddy, McFather, Darth Vader) are priced using amenity-package cost only, the base pool shell price for those still needs to be added once available.
- The lead form that unlocks the preview posts to the HubSpot "Aloha Yard Preview Lead Form" (portal and form IDs in the `HUBSPOT` block in `index.html`). If HubSpot rejects a field (for example one that is not on the form), the lead is sent again without it and a full copy is saved to the Netlify form "lead-capture" with the error. If HubSpot fails completely, the lead goes to Netlify instead.
- The AI-generated preview is a best-effort visualization, not a to-scale architectural rendering. The pool's shape and size are guided by an on-photo outline when the customer provides a reference measurement, but placement and exact proportions can still vary between generations.
