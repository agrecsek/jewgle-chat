# Jewgle Chat

Jewgle Chat is a private, invitation-only workspace for about 10 people. Share messages, screenshots, artwork, memes, GIFs, and files in member-created spaces, group chats, or private direct messages. Membership, conversations, and attachments persist in Supabase.

## Run locally

Use Node.js 24 and npm. Leave `supabase.client.json` blank to use a local project through `.env.local`. Copy `.env.example` to `.env.local` and enter the public Supabase values from [SETUP.md](SETUP.md). For Cloudflare Pages, see [Configure Supabase in GitHub](DEPLOYMENT.md#configure-supabase-in-github).

```sh
npm install
npm run dev
npm run build
npm run preview
```

Without a Supabase connection, the application displays its sign-in page and setup status. A newly installed workspace starts without spaces.

## Verify

```sh
npm run lint
npm run typecheck
npm test
npx playwright install chromium
npm run test:browser
```

The standard suite runs the real migrations in PGlite against fixture Auth and Storage schemas. Browser tests exercise the built UI with a simulated Supabase connection. The live suite is for an isolated local Supabase stack. See [SETUP.md](SETUP.md) for its command and the two-account hosted acceptance checks.

## Use the workspace

- Use **+** beside **Spaces** to create a space and invite current members. Space owners can assign managers, transfer ownership, and archive or delete their space from conversation settings. Any space member can edit its name or description.
- Click **New chat** to start a direct message or select several people and name a group.
- Send with Enter. Use Shift+Enter for a new line, **B** for bold, backticks for inline code, and **@** to select a member.
- To leave a direct message, open **Conversation settings → Leave conversation** or use its sidebar menu. The other participant retains access until they leave. Start multi-person conversations as spaces.
- Paste or drop images into the composer, choose files, or use the camera control on mobile. Add individual captions or choose **Pixel art** to preserve hard edges.
- Use **Files & media → Images** for the conversation gallery. The image viewer supports zoom, navigation, and download.
- Use the message action menu to quote a message, reply in a thread, react, star, pin, copy, or manage messages you sent.
- Use **Add people** from a space you manage to email an invitation. Recipients accept with the matching Google account from the email link or **Your invitations** and open that space directly. Administrators can also manage invitations in **Administration → Invitations**. Use a free dedicated Gmail sender with the existing website address. [Email setup](SETUP.md#5-enable-space-email-invitations)
- Jewgle Chat production deployment.

## Operational guides

- [SETUP.md](SETUP.md) covers Google OAuth, Supabase, storage cleanup, and first administrator setup.
- [DEPLOYMENT.md](DEPLOYMENT.md) covers GitHub, Cloudflare Pages, and current free-tier allowances.
- [SECURITY.md](SECURITY.md) describes the permission model, test coverage, and security limitations.
