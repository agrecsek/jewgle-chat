# Deploy to Cloudflare Pages

## Deploy from GitHub

1. Use a GitHub repository you control. A private GitHub repository works with Cloudflare's GitHub integration.
2. Push this application and its lockfile to the production branch, usually `main`. Run `npm run build` and the tests before deploying. GitHub Actions runs the validation suite on pushes and pull requests.
3. In Cloudflare, go to **Workers & Pages → Create application → Pages → Connect to Git** and select the repository. If the Pages setup offers Git integration through **Import an existing Git repository**, choose that path.
4. Try the project name `jewgle-chat`, then `jewglechat`, then `jewgle`, depending on availability. Record the actual HTTPS `pages.dev` origin.
5. Use the React (Vite) preset or enter `npm run build` for Build command and `dist` for Build output directory. Set `NODE_VERSION` to `24` if the build image defaults to an older version.
6. Set the public Supabase values in [supabase.client.json](supabase.client.json) using the instructions below. You can also leave both fields empty and supply `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` as production build variables.
7. Deploy and open the HTTPS production URL. Copy that origin to the Google OAuth client, Supabase Site URL and redirect allowlist, and the Edge Function `ALLOWED_ORIGINS` as described in [SETUP.md](SETUP.md). Use the stable production origin for published invitation links.
8. Check that `/join` and `/auth/callback` load the app, `/manifest.webmanifest` and `/sw.js` are served, and the default response includes the Content Security Policy. Run the two-account acceptance checks.

The repository includes Pages `_redirects` and `_headers`. The preview command only serves the compiled frontend and does not reproduce Cloudflare's header rules. [Cloudflare Pages build configuration](https://developers.cloudflare.com/pages/configuration/build-configuration/) [Cloudflare Pages Git integration](https://developers.cloudflare.com/pages/configuration/git-integration/)

## Configure Supabase in GitHub

1. In the Supabase dashboard, open the intended project. Copy its Project URL from **Connect**. Under **Settings → API Keys**, copy the key beginning with `sb_publishable_`.
2. In GitHub, open `supabase.client.json` at the root of the repository and click the pencil icon. Put the Project URL in `url` and the publishable key in `publishableKey`. Replace both example values below and keep the JSON quotes.

   ```json
   {
     "url": "https://YOUR_PROJECT_REF.supabase.co",
     "publishableKey": "sb_publishable_REPLACE_WITH_YOUR_KEY"
   }
   ```

3. Commit the edited file to the production branch, usually `main`, or merge a pull request with the edit. Both values are designed for public browser use. Keep the service-role key, database password, Google OAuth client secret, and media cleanup secret in their respective private settings.
4. In Cloudflare Pages, set the Build command to `npm run build` and the output directory to `dist`. Remove any earlier build command that required the two `VITE_SUPABASE_*` variables. Wait for the new Production deployment and confirm the Google sign-in button is enabled.

A populated file takes precedence over the build variables. Leave both fields blank when using environment variables instead. Cloudflare incorporates the file when it builds the deployed commit. [Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys)

## Free-tier operating estimate

Expected recurring hosting cost is **$0 per month** for this configuration while usage remains within the Free plans. A `pages.dev` hostname and basic Google OAuth avoid domain registration and email delivery costs. Supabase can pause free projects after a week of inactivity. A paused project must be restored by its owner. [Supabase pricing and quotas](https://supabase.com/pricing)

| Allowance | Free tier |
| --- | --- |
| Supabase database and Storage | 500 MB database, 1 GB file storage |
| Supabase egress | 5 GB egress plus 5 GB cached egress |
| Supabase Realtime | 200 peak connections, 2 million messages per month |
| Supabase Edge Functions | 500,000 monthly invocations |
| Cloudflare Pages | 500 builds per month, one build at a time |

The application defaults to an 850 MiB storage budget. It blocks new reserved uploads once that budget would be exceeded. The storage budget does not cap download egress. In Supabase **Usage**, monitor monthly egress and Realtime usage. For example, 2,000 images averaging 200 KB and viewed by all ten members would transfer about 4 GB before repeat views and downloads. [Cloudflare Pages limits](https://developers.cloudflare.com/pages/platform/limits/) [Supabase pricing and quotas](https://supabase.com/pricing)

## Maintenance and limitations

- Browser notifications require permission and an open app session. Background push after the app closes requires a push delivery service.
- The browser generates temporary thumbnails from a single optimized stored image. Opening the viewer or downloading a file fetches that stored image. Photos usually target 100–250 KB at up to 1,600 pixels. Keep original artwork separately if you need archival fidelity. GIFs, animated PNG/WebP, and pixel art can remain substantially larger.
- Browser support for HEIC decoding and some audio/video codecs varies. Use JPEG, PNG, or WebP if HEIC cannot be decoded. Unsupported media remains downloadable.
- Keep a private backup of shared spaces and any irreplaceable media. Shared-space JSON exports contain message records. They do not copy Storage bytes or grant access to private chats.
