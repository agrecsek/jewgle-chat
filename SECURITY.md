# Security and privacy

Jewgle Chat protects conversations and files through authenticated membership, database access controls, private buckets, and HTTPS in transit. Messages are readable by the database operator and authorized members. End-to-end encryption and malware scanning are outside this version.

## Authorization

- Google Identity and application enrollment are separate. The database checks the verified Google identity before accepting an invitation and records its stable provider identifier.
- Each invitation binds its space and recipient address to a 256-bit random token stored as a SHA-256 digest. The authenticated Google email must be verified and match the recipient. Acceptance locks the invitation and consumes it once. Invitations expire after seven days. Resends rotate the token. Each authenticated identity is limited to eight redemption attempts in a 15-minute window. Sending is limited to space owners, space managers, and workspace administrators, with a one-minute resend delay and rolling limits of 5 per recipient, 20 per sender, and 80 per workspace every 24 hours. Gmail plus-addresses, dotted addresses, and `googlemail.com` aliases share one mailbox limit. Acceptance still matches the invited verified email address.
- Gmail delivery uses a dedicated sender account with only `gmail.send` and uses HTTPS. The Edge Function refreshes its token server-side using Supabase Edge Function Secrets. Logs record only failure stages.
- Space ownership is recorded on the conversation. Manager roles are scoped to active memberships. Leaving clears the role and removes access to the space history and private attachments. Quotes store a same-conversation message reference. RLS applies when reading the original and its attachment indicator.
- The invitation inbox matches the verified sign-in email in the database. It returns the space, inviter and expiry without invitation tokens. Inbox and link acceptance share one lock and consume the same invitation.
- Leaving a DM revokes that participant’s membership. A second departure soft-retires the conversation. A new DM has its own history and membership rows.
- Postgres Row Level Security protects every private application table and both Storage buckets. Mutations use narrowly granted functions that derive caller identity from the signed session. The owner-only bootstrap function has no application grant.
- A member needs a current conversation membership to read or write messages and attachments. An application administrator cannot read or export a private direct or group conversation they do not belong to. Shared-space moderation and export require the administrator to be a participant. Administration changes are audited.
- Disabling a user updates the server-side membership record immediately. The user loses API and Storage access and receives a self-only account signal to close the workspace. Removing a user also revokes room memberships. A ban stays tied to the verified Google identity.
- Realtime publishes authorized changes using Postgres Changes and Row Level Security. Presence and typing rows are server-attributed and expire. Messages and attachments use soft deletion so the app can publish authorized update events without a global delete stream.

## Uploads and browser data

- The browser sends media to an authenticated Edge Function. The database checks the filename extension, membership, quota, and declared size. The Edge Function checks byte signatures and stores non-inline formats as `application/octet-stream`. A database Storage trigger checks the actual object size and media type against the reservation.
- Private authenticated downloads recheck membership. The app does not issue long-lived share links. The browser uses revocable Blob URLs for inline display. PDF pages render in a worker and canvas without document actions or scripts.
- Server code holds the service-role key. Only the Supabase project URL and publishable key are embedded in the Vite build. Keep local environment files ignored and restrict Supabase Dashboard access.
- React renders messages and captions as text with narrowly scoped links, bold, and code formatting. External GIF previews require an explicit click because fetching them discloses the viewer's IP address to the media host.
- The service worker caches only public static assets and a generic offline page. OAuth callbacks, invitation links, API responses, and attachments are excluded from that cache. Session persistence uses the Supabase client's origin-local token storage. Signing out clears the Supabase session. Revocation cannot recall data already downloaded or captured.
- The privacy of trusted small groups still depends on who receives an invitation and what members redistribute. Media signature checks limit format spoofing. They do not identify malicious documents, crafted media, or content inside archives.

## Verification scopes

- `npm test` applies the actual SQL migrations in a PostgreSQL engine with fixture Auth and Storage tables. It verifies RLS, permissions, invitation outcomes, upload reservations, cleanup, private search, membership revocation, and basic message behavior.
- `npm run test:browser` exercises responsive views and UI flows against intercepted endpoints. It does not validate hosted Google login or multi-user Realtime.
- `npm run test:live` targets a disposable local Supabase project with real Realtime and Storage APIs. Production OAuth, HTTPS deployment, and device-specific behavior require the acceptance steps in [SETUP.md](SETUP.md).
