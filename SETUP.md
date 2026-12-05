# Set up Jewgle Chat

## 1. Create a free Supabase project

1. Create a Supabase project on the Free plan. Save its database password in your password manager.
2. Open **Connect** or **Settings → API Keys**. Record the project URL (`https://PROJECT_REF.supabase.co`) and its **publishable key**.
3. Install the Supabase CLI using its documented installation method. Run these commands from this repository.

   ```sh
   supabase login
   supabase link --project-ref PROJECT_REF
   supabase db push
   ```

   The migrations create the database functions, Row Level Security policies, the Realtime publication entries, and two private Storage buckets. Apply migrations in order through the SQL Editor if you use the dashboard for database setup. [Supabase CLI documentation](https://supabase.com/docs/guides/local-development/cli/getting-started)

### Upgrade an existing Jewgle Chat project through the SQL Editor

On a project where the first three migrations are already applied, run only
[202612030001_member_spaces.sql](supabase/migrations/202612030001_member_spaces.sql).
The original version of migration 1 seeded two spaces. That seed was removed
from migration 1 for new installations. Existing projects should keep their
applied version of migration 1 and apply migration 4 as an upgrade.

1. Open the correct Supabase project and select **SQL Editor → New query**.
2. Run this read-only query to review the legacy candidates. The original seed
   made two ownerless spaces with the same timestamp. App-created spaces have
   an owner. Names can differ if the original spaces were renamed.

   ```sql
   select c.id, s.name, c.created_at, c.deleted_at
   from public.conversations c
   join public.spaces s on s.id = c.id
   where c.kind = 'space' and c.created_by is null
   order by c.created_at, s.name;
   ```

   If the legacy candidates are unfamiliar, pause before running the upgrade.
   The migration stops if an ownerless set does not match the expected cohort size
   and timestamp. A fresh install has zero candidates.
3. Open the migration file in GitHub, click **Raw**, copy the entire file, and
   paste it into a **new** SQL Editor query. Click **Run** once. The file wraps
   its changes in a transaction. The editor may report success without result rows.
4. Run the query again. The original spaces should have a `deleted_at` timestamp.
   After deploying the updated frontend, confirm the original rooms are absent
   and that user-created spaces and direct messages remain available.

Retired spaces and their historical messages and files remain stored. Their
members lose access. There is no reset or physical deletion. The same retention
behavior applies when an owner deletes a space through the app. The default
join setting applies only to future workspace members while the space is active.
Owners can invite current active members separately.

## 2. Configure Google OAuth

1. Open Google Cloud Console and select or create the project you control.
2. Open **Google Auth Platform**. Under **Branding**, enter *Jewgle Chat*, your support email, and your developer contact email. Complete any requested branding and domain verification for your chosen audience and homepage.
3. Under **Audience**, select **External** for friends using personal Google accounts. Use **Testing** only during setup with its tester list, then choose **Publish app** to use **In production** for invitation-based enrollment without a Google tester list.
4. Under **Data Access**, use only `openid`, `email`, and `profile`.
5. Open **Clients → Create client → Web application**. Under **Authorized JavaScript origins**, add the final Pages origin, such as `https://jewgle-chat.pages.dev`. Add `http://localhost:5173` temporarily if you will test against the hosted Supabase project from Vite. Use the actual origin without a path or trailing slash.
6. Under **Authorized redirect URIs**, paste the callback shown in the Supabase Google provider settings, usually `https://PROJECT_REF.supabase.co/auth/v1/callback`.
7. In Supabase, open **Authentication → Sign In / Providers → Google**, enable Google, paste the OAuth Client ID and Client Secret, and save. Keep nonce verification enabled. Disable Email, Phone, anonymous sign-in, manual identity linking, and unused OAuth providers.
8. Allow creation of Auth user records for Google OAuth. An Auth user record without an active Jewgle Chat membership has no access to the workspace, member directory, search, or private Storage.
9. In Supabase **Authentication → URL Configuration**, set **Site URL** to the final Pages origin. Add the exact redirect URL `https://YOUR_SITE.pages.dev/auth/callback`. During local development with the hosted project, also add `http://localhost:5173/auth/callback`. Use exact origins and paths for production. [Supabase Google sign-in configuration](https://supabase.com/docs/guides/auth/social-sign-in/auth-google) [Google Auth Platform](https://console.cloud.google.com/auth/overview)

Google handles account recovery and email verification. Jewgle Chat sends space invitations through a dedicated personal Gmail account or optional Resend, separately from Supabase Auth email quotas.

## 3. Deploy private media functions

Set the exact legitimate browser origins as a comma-separated value. Use a separate, randomly generated 32-byte cleanup secret. Never place either the service-role key or the cleanup secret in a frontend environment variable.

```sh
supabase secrets set ALLOWED_ORIGINS=https://YOUR_SITE.pages.dev
supabase secrets set MEDIA_CLEANUP_SECRET=REPLACE_WITH_A_RANDOM_32_BYTE_SECRET
supabase functions deploy media
supabase functions deploy media-cleanup
```

The CLI reads the function settings in `supabase/config.toml`. The media function verifies the caller's access token with Supabase Auth and checks application membership. The cleanup function requires its own secret. Supabase supplies project and service-role environment variables to deployed functions.

For local Vite development against the same Supabase project, explicitly add `http://localhost:5173` to `ALLOWED_ORIGINS` and remove it when you finish. Supabase buckets should remain private. The provider's project upload limit must permit the largest configured file, up to the free-tier maximum. Set database upload limits below any separate gateway limit.

### Upgrade an existing project with the Storage upload fix

1. Open the Supabase project and select **SQL Editor → New query**. Copy the full
   [202612040001_storage_upload_commit.sql](supabase/migrations/202612040001_storage_upload_commit.sql)
   file into the editor, then click **Run** once. Apply any earlier pending
   migrations first. The upgrade checks the final Storage object at transaction
   commit. The permission probe rolls back before this check. The migration
   preserves existing reservations, buckets, objects, and access policies. The
   updated Edge Function confirms that Storage actually committed the object
   before returning upload success.
2. Verify the two triggers in a new SQL Editor query. Both rows should report
   `deferrable = true` and `initially_deferred = true`.

   ```sql
   select tgname, tgdeferrable as deferrable, tginitdeferred as initially_deferred
   from pg_trigger
   where tgrelid = 'storage.objects'::regclass
     and tgname in ('jewgle_storage_commit_guard', 'jewgle_storage_update_guard')
   order by tgname;
   ```

3. In **Edge Functions → media → Code**, replace the existing `index.ts` with
   [the updated file](supabase/functions/media/index.ts). Keep
   `file-validation.ts` beside it and click **Deploy updates**. Keep the
   existing JWT setting and secrets. The `media-cleanup` function needs no
   redeployment for this fix.
4. Retry a small PNG, JPEG, or GIF. Send the message and check that another
   member of the conversation can download the file. If a write fails, look in
   **Edge Functions → media → Logs** for `media_upload_failed`. The structured
   entry includes the stage, a request reference, and a classified error when
   available. File data, paths, and credentials are excluded from these logs.

### Schedule cleanup

In **Integrations → Cron**, enable Cron and create a job to run hourly. Enable `pg_net` and Vault if the HTTP-job UI requires them. Store the same value as the Edge Function's `MEDIA_CLEANUP_SECRET` in Supabase Vault under `jewgle_media_cleanup_secret`. Choose SQL for the job, set the schedule to `17 * * * *`, and use the SQL below with your project reference.

```sql
select net.http_post(
  url := 'https://PROJECT_REF.supabase.co/functions/v1/media-cleanup',
  headers := jsonb_build_object(
    'Content-Type', 'application/json',
    'x-cleanup-secret', (
      select decrypted_secret from vault.decrypted_secrets
      where name = 'jewgle_media_cleanup_secret'
    )
  ),
  body := '{}'::jsonb
);
```

The job clears abandoned upload reservations and bytes explicitly removed by an authorized person. It leaves live attachments and messages intact. If a cleanup request fails, the next scheduled run retries eligible objects. Track scheduled invocations in the Edge Function logs. [Supabase scheduled Edge Functions](https://supabase.com/docs/guides/functions/schedule-functions)

## 4. Create the first administrator

1. Run the app locally with `.env.local` or deploy it following [DEPLOYMENT.md](DEPLOYMENT.md).
2. Sign in with the Google account that should administer the workspace. You will see an invitation-required screen on your first sign-in.
3. In the Supabase dashboard, open **Authentication → Users**, select that account and copy its User UID. Confirm the Google identity belongs to the account holder.
4. As the database owner, run this once in the **SQL Editor** after replacing the placeholder.

   ```sql
   select private.bootstrap_admin('PASTE_AUTH_USER_UID'::uuid);
   ```

5. Reload Jewgle Chat. **Administration** is now available. Create a space using **+** beside **Spaces**, or open a space you manage. After configuring invitation delivery, use **Add people** to email invitations.

## 5. Enable space email invitations

### Set up a dedicated Gmail sender

Use a free personal `@gmail.com` account created for Jewgle Chat invitations. The website stays at `jewgle-chat.pages.dev`. Google Cloud's Standard Tier is free and requires no billing account. Jewgle Chat limits invitation attempts to 80 per workspace, 20 per inviter, and 5 per recipient in a rolling 24-hour window. Gmail's own sending limits also apply. [Google Cloud usage tiers](https://developers.google.com/workspace/guides/quota-usage-tiers) · [Gmail sending limits](https://support.google.com/mail/answer/22839)

1. Sign in as the dedicated sender, preferably in a separate browser profile. Open the **Personal mode onboarding** page and create a new project for invitation delivery. Use a name such as **Jewgle Chat Invitation Sender**. Keep your existing Google sign-in project for members. Personal mode allows only the account that created the sender project to authorize Gmail and avoids the seven-day expiration for OAuth apps in External Testing. [Personal mode onboarding](https://console.cloud.google.com/auth/overview/personal) · [Google's Personal mode guide](https://support.google.com/cloud/answer/15544987#personal-mode)
2. In Personal mode onboarding, choose **Web application**. Under **Authorized redirect URIs**, add exactly `https://developers.google.com/oauthplayground`. Leave JavaScript origins empty. Complete setup and securely save the displayed **Client ID** and **Client secret**. Google may show the full secret only when you create it. With the new project selected, open the **Gmail API** page and click **Enable**. [Gmail API Library entry](https://console.cloud.google.com/apis/library/gmail.googleapis.com)
3. Open **OAuth 2.0 Playground** in the sender's browser profile. Click the gear in the upper right, choose **Server-side**, set **Access type** to **Offline** and the prompt to **Consent**, then check **Use your own OAuth credentials**. Enter the sender project's Client ID and Client secret. Using Playground's default credentials would make its refresh token expire after 24 hours. [OAuth 2.0 Playground](https://developers.google.com/oauthplayground/) · [Google's Playground instructions](https://developers.google.com/explorer-help/code-samples)
4. In Playground **Step 1**, paste exactly `https://www.googleapis.com/auth/gmail.send` into **Input your own scopes**, then click **Authorize APIs**. Select the dedicated sender and approve sending email. In **Step 2**, click **Exchange authorization code for tokens**. Copy the **Refresh token**. Jewgle Chat uses that value to obtain short-lived access tokens. Only the dedicated sender authorizes Gmail. Inviters and recipients continue to use ordinary Google sign-in. [Gmail API scopes](https://developers.google.com/workspace/gmail/api/auth/scopes)
5. Open **jewgle → Edge Functions → Secrets** in Supabase and add these entries.

   | Name | Value |
   | --- | --- |
   | `INVITE_EMAIL_PROVIDER` | `gmail` |
   | `INVITE_APP_ORIGIN` | `https://jewgle-chat.pages.dev` with no trailing slash |
   | `GMAIL_SENDER_EMAIL` | The dedicated `@gmail.com` address you used in steps 1 and 4, with no display name |
   | `GMAIL_CLIENT_ID` | The sender project's Client ID |
   | `GMAIL_CLIENT_SECRET` | The sender project's Client secret |
   | `GMAIL_REFRESH_TOKEN` | The Refresh token from Playground Step 2 |

   Keep the client secret and refresh token in Supabase Edge Function Secrets. Supabase supplies its own built-in credentials to the function. The Google sign-in settings in Supabase stay as they are. Once delivery works, you can remove the Playground redirect URI from the sender client. Restore it temporarily if you ever need to authorize again. [Supabase function secrets](https://supabase.com/docs/guides/functions/secrets) · [Google's Playground cleanup instructions](https://developers.google.com/admob/api/v1/how-tos/playground)

### Optional Resend setup

If you already use a domain verified in Resend, set `INVITE_EMAIL_PROVIDER` to `resend`. Set `INVITE_APP_ORIGIN` to the website origin, `RESEND_API_KEY` to a Sending access key, and `INVITE_FROM_EMAIL` to a sender such as `Jewgle Chat <invites@notify.example.org>` on the verified domain. Leave link and open tracking disabled. Resend's test sender only delivers to the email on the Resend account. [Resend domain setup](https://resend.com/docs/dashboard/domains/introduction) · [Resend test-sender limit](https://resend.com/docs/knowledge-base/403-error-resend-dev-domain)

### Deploy the function and activate invitations

1. Open **Edge Functions → Deploy a new function → Via Editor**. Name it `space-invitations`. Copy the [entry point](supabase/functions/space-invitations/index.ts), [shared template and Resend helper](supabase/functions/space-invitations/email.ts), and [Gmail helper](supabase/functions/space-invitations/gmail.ts) into files named `index.ts`, `email.ts`, and `gmail.ts`. Deploy. Open **Details** for the function and turn off **Verify JWT with legacy secret**. The function validates the caller's session through Supabase Auth before any invitation operations. [Supabase Dashboard deployment](https://supabase.com/docs/guides/functions/quickstart-dashboard)
2. When the Edge Function and secrets are ready, open **SQL Editor → New query** in **jewgle**. Paste all of [202612040002_space_email_invitations.sql](supabase/migrations/202612040002_space_email_invitations.sql) and click **Run** once. Apply earlier migrations first if any are pending. This step disables legacy shared invitation links immediately. Existing accounts and memberships stay in place.
3. Merge the frontend changes and wait for the Cloudflare Pages production deployment. Open a space you manage, select **Add people**, and send a test invitation to a second Google account. Check the sender's **Sent** folder and the recipient's Inbox or Spam. Open the invitation in a separate browser profile and sign in with the invited account. Confirm the requested space opens.
4. Owners, space managers, and administrators can view, resend, and revoke invitations from **Add people**. Administrators can also open **Administration → Invitations** and select a space. Resending makes the previous link unusable and starts a fresh seven-day period. A new workspace member joins the invited space plus any active spaces with automatic membership enabled. Existing workspace members gain access to the invited space.

### Troubleshoot Gmail delivery

- If the app says delivery is unconfigured, compare the Edge Function secret names with the table. Check that the sender is a personal `@gmail.com` address and the origin has no trailing slash.
- In **Edge Functions → space-invitations → Logs**, look for `gmail_oauth_failed`. Confirm you used the sender project's credentials in Playground and granted only `gmail.send` as the dedicated account. If Google revoked the grant or the token expired, repeat the Playground steps and replace `GMAIL_REFRESH_TOKEN`.
- For `gmail_send_failed`, confirm that Gmail API is enabled in the sender project. Check the sender's **Sent** folder before retrying because Gmail may have accepted a request that timed out. Check your Gmail sending limits if Google rejects more messages. Once the issue is resolved, use **Retry** beside the invitation after one minute. [Gmail API error help](https://developers.google.com/workspace/gmail/api/guides/handle-errors)

## 6. Deploy space roles and quoted replies

1. Open the **jewgle** project in Supabase. If you have not completed the Gmail invitation deployment, finish the Edge Function and SQL steps in section 5 first. Keep the existing invitation and media secrets.
2. Open **SQL Editor → New query**. Open the raw version of [202612040003_space_roles_quoted_replies.sql](supabase/migrations/202612040003_space_roles_quoted_replies.sql), copy the entire file, paste it into the SQL Editor, and click **Run** once. This migration runs in a transaction. It preserves existing spaces, owners, pending invitation links, accounts, messages, and files. Existing space participants start as Members unless they already own the space. The migration adds `spaces` to Supabase Realtime.
3. Merge the frontend PR after the migration succeeds and wait for the Cloudflare Pages production deployment. The `space-invitations`, `media`, and `media-cleanup` Edge Functions already deployed for the earlier migrations need no update.
4. Test in a space you create for this check. Invite or add another member. Open the space in two browser profiles. As the owner, open **Conversation settings → Manage space** and promote the second person to Manager. Confirm they can use **Add people**. As the other member, use **Edit space details** and confirm the new name appears for the owner.
5. Send a message, then use **Quote in reply** on it. Send the quote by pressing Enter and check that the message field is ready for your next message. Click the sent quote to jump to the original. Test **Leave space** with the second person and confirm their sidebar no longer shows the space.
6. To transfer ownership, select **Transfer ownership** beside an active space member and confirm. The previous owner becomes a Manager and can leave. To retire a space, use **Manage space → Delete space** and confirm. The space disappears for all participants and its stored messages and files are retained.

## 7. Deploy direct conversation updates and invitation recovery

1. Open **Supabase → jewgle → SQL Editor → New query**. If you have not run the PR #7 migration, complete section 6 first. Copy the entire raw [202612050001_direct_leaving_and_invitation_inbox.sql](supabase/migrations/202612050001_direct_leaving_and_invitation_inbox.sql), paste it into the editor, and click **Run** once. The migration keeps pending links, messages, attachments, and existing group conversations.
2. Merge the frontend pull request after the SQL succeeds. Wait for **Cloudflare Pages → jewgle-chat → Deployments** to show the new production build. Your existing Google sign-in settings, Gmail sender credentials, and site address still apply. The existing `space-invitations`, `media`, and `media-cleanup` Edge Functions need no updates.
3. Open Jewgle Chat using the production URL and refresh the page so the new bundle loads. Then follow the checklist below.

### Production smoke test

- **Existing invitation link and new signup.** In a fresh browser profile, open a still-valid invitation sent before the upgrade. Confirm Jewgle Chat recognizes the invitation before Google sign-in. Sign in with the intended Google account and check that the space opens and the account can sign back in. Use a separate valid link to repeat while already signed in.
- **Invitation inbox.** Invite a verified Google email to two test spaces. Visit the homepage directly and sign in as that account. Verify **Your invitations** shows both entries. Decline one and join the other. An existing member can reach the same screen from **Account menu → Your invitations**.
- **Wrong account and invitation states.** Open a valid link while signed in to another Google account. Confirm the page offers **Use a different Google account** and that the intended account can still use the link. Separately check a revoked link, an expired link if one is available, and a link that was already accepted.
- **Outlook address.** Repeat with an Outlook email that is also the verified email on the recipient’s Google account. Choose that Google account for sign-in.
- **Leave a DM.** From two test accounts, open the same DM and share a test file. Have one leave via the sidebar menu and confirm that only the remaining participant can see the departure notice, prior messages and file. Open a new DM between the two accounts and confirm it has no earlier history. Leave the old DM from the remaining account and verify it disappears.
- **Roles and existing groups.** Open a test space’s member list, use the role pill to promote a member, and confirm that transferring ownership prompts for confirmation. In a test legacy group, open **Conversation settings → Convert to space** as the creator or a participating administrator. Check that the converted group appears under **Spaces** with its history and participants.

## 8. Deploy notification sounds, unread favicon and emoji

1. In **Supabase → jewgle → SQL Editor → New query**, copy and paste the entire raw [202612050002_notification_preferences_and_emoji.sql](supabase/migrations/202612050002_notification_preferences_and_emoji.sql). Click **Run** once after the PR #8 migration. This migration defaults sounds to on, keeps existing mutes and reactions, and adds the new reactions and Realtime subscriptions.
2. After the SQL succeeds, merge PR #9 and wait for **Cloudflare Pages → jewgle-chat → Deployments** to show a successful production deployment. Reload Jewgle Chat. The existing media and invitation Edge Functions, Google settings, and Gmail credentials need no changes.
3. Use the checklist below with two accounts. Keep the receiving account open in a separate browser profile or device.

### Production smoke test

- Click or tap in the receiving workspace once, then switch to another tab. Send a message from the other account to an unmuted DM and a space. Confirm the receiving device plays a short chime and shows a red dot on the tab. A browser may restrict background audio, particularly on mobile.
- Open the same account in two tabs of the same browser profile and interact in each. Send one message and listen for a single chime. Send while the receiver is viewing another tab and confirm the message stays unread. Read all unmuted messages and confirm the original favicon returns.
- Mute a space and a DM and repeat. Their in-app unread counts should still increase. Open **Account settings → Notification sounds**, turn sounds off, reload, and verify the setting is saved. The unread favicon still follows unread state.
- In a message composer and a thread, place the cursor inside a draft, open the emoji picker, and insert an emoji. Check a new reaction such as 🗿, confirm older bold text still renders, and check the picker at a narrow mobile width.
- Try a previously issued, still-valid invitation, a new two-person DM, and a private attachment download. These flows should work with the current configuration.

## 9. Test against real services

The local integration script uses throwaway Auth accounts and verifies the PostgREST, Realtime, Edge upload, and Storage paths of a running local Supabase stack. Run it against a freshly migrated local database used only for testing.

```sh
supabase start
npm run test:live
```

If you installed the CLI outside your PATH, set `SUPABASE_CLI` to its executable path. The script rejects a nonlocal Supabase target and creates test identities solely in the local Auth schema. Real Google OAuth and Cloudflare deployment require separately configured accounts.

For acceptance on your hosted app:

1. Bootstrap the first admin. Invite two Google addresses from a space. Open each email in a separate browser profile and sign in with the matching Google account. Confirm both open the intended space and can sign back in without an invitation.
2. Create a space with both users as members and open it as both users. Send a message, upload images, reply in a thread, react, refresh, then sign out and in. Verify the receiving browser updates without refresh. Check unread indicators from another room.
3. Open a direct chat between those two users. Upload an image, open the Files & media gallery, and copy the attachment object's path using the database owner view. Verify an authenticated nonparticipant cannot download the path through Storage or find the message using global search. Repeat in a restricted space. Verify the administrator cannot read a direct chat they did not join.
4. Revoke a pending invitation and verify that its link no longer works. Forward a different pending invitation to a third Google account and verify access is denied. Verify a regular member cannot open admin RPCs. Disable one member while they are signed in and verify the workspace closes, direct API reads stop, and redemption stays blocked.
5. Check image pasting, drag and drop, multiple files, camera/photo selection, GIF animation, pixel art, file-size rejection, and download on actual mobile and desktop browsers. Verify theme switching, installability, and sign-out.
