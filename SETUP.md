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

Google handles account recovery and email verification. Jewgle Chat sends space invitations through Resend, independently of Supabase Auth email quotas.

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

### Set up the sender

1. Create a Resend Free account. For delivery to other people, use a domain or subdomain you already control, such as `notify.example.org`. Resend's test sender only sends to the email address on your Resend account. The app can keep its existing `pages.dev` address. [Resend Free plan](https://resend.com/pricing) · [Test-sender restriction](https://resend.com/docs/knowledge-base/403-error-resend-dev-domain)
2. In Resend, open **Domains → Add Domain**. Add the sender domain, copy the DNS records Resend provides to your DNS provider, then click **Verify DNS Records** in Resend. Keep any existing Cloudflare Pages records. Leave click and open tracking disabled so Resend delivers the original invitation link. [Resend domain setup](https://resend.com/docs/dashboard/domains/introduction)
3. In Resend, open **API Keys → Create API Key**. Choose **Sending access**, restrict the key to your verified domain, and copy it for the next step. [Resend API keys](https://resend.com/docs/dashboard/api-keys/introduction)

### Configure and deploy the Edge Function

4. In your **jewgle** Supabase project, open **Edge Functions → Secrets** and add these entries.

   | Name | Value |
   | --- | --- |
   | `RESEND_API_KEY` | The sending key from Resend |
   | `INVITE_FROM_EMAIL` | `Jewgle Chat <invites@notify.example.org>` using your verified domain |
   | `INVITE_APP_ORIGIN` | `https://jewgle-chat.pages.dev` with no trailing slash |

   Supabase provides the built-in Edge Function credentials. Keep the Resend key in Edge Function Secrets. [Supabase function secrets](https://supabase.com/docs/guides/functions/secrets)
5. Open **Edge Functions → Deploy a new function → Via Editor**. Name it `space-invitations`. Replace `index.ts` with the [entry point](supabase/functions/space-invitations/index.ts). Add a second file named `email.ts` and paste the [email template and delivery helper](supabase/functions/space-invitations/email.ts). Deploy, then open **Details** for the function and turn off **Verify JWT with legacy secret**. The function checks the caller's session with Supabase Auth before performing any invitation operations. [Supabase Dashboard deployment](https://supabase.com/docs/guides/functions/quickstart-dashboard)

### Activate the database changes and publish the frontend

6. Once the Edge Function and secrets are ready, open **SQL Editor → New query** in **jewgle**. Paste all of [202612040002_space_email_invitations.sql](supabase/migrations/202612040002_space_email_invitations.sql) and click **Run** once. Apply earlier migrations first if any are pending. This step disables legacy shared invitation links immediately. Existing accounts and memberships stay in place.
7. Merge the frontend changes and wait for the Cloudflare Pages production deployment. Open a space you manage, select **Add people**, and send a test invitation. Open it in a separate browser profile and sign in with the invited Google account. Confirm the requested space opens. If delivery fails, check Resend's email activity and the Supabase function logs, correct the configuration, then use **Retry** beside the invitation after one minute.
8. Owners and administrators can view, resend, and revoke invitations from **Add people**. Administrators can also open **Administration → Invitations** and select a space. Resending makes the previous link unusable and starts a fresh seven-day period. A new workspace member joins the invited space plus any active spaces with automatic membership enabled. Existing workspace members gain access to the invited space.

## 6. Test against real services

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
