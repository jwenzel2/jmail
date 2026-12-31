# Production deployment

This guide installs jmail at `/opt/jmail` on a Linux host using systemd and Nginx. The API and
compiled web application run on the web host. Spam reports are sent straight from the API to the
Rspamd controller's HTTP API, so nothing jmail-specific runs on the mail host.

## Prerequisites

- Node.js 24 or newer
- pnpm 12.29.0, normally enabled through Corepack
- PostgreSQL or MariaDB 10.11 or later
- Python 3 for the interactive setup wizard
- Nginx or another static file server and reverse proxy
- An OIDC provider and existing Dovecot/Postfix mail stack

The host must be able to reach the selected database, the OIDC provider, Dovecot, Postfix, and, when enabled,
the Rspamd controller. Configure the mail stack and OIDC provider using the examples under `packaging/`.

## AlmaLinux packages

On AlmaLinux 9, install the base packages:

```bash
dnf install -y curl git nginx openssl sudo policycoreutils-python-utils firewalld
```

Install Node.js 24 from the NodeSource 24 repository. Disable the AlmaLinux Node.js module first so
it does not override the NodeSource package:

```bash
dnf module disable -y nodejs
curl -fsSL https://rpm.nodesource.com/setup_24.x -o /tmp/nodesource_setup.sh
bash /tmp/nodesource_setup.sh
dnf clean all
dnf install -y nodejs

node --version
npm --version
corepack --version
```

The Node version must begin with `v24.` or be newer. If `dnf` still offers Node 20, inspect the
enabled NodeSource repository and confirm its URL contains `node_24.x`:

```bash
dnf repolist
dnf repoquery --latest-limit=1 --repo=nodesource-nodejs nodejs
grep -R 'node_[0-9][0-9].x' /etc/yum.repos.d/nodesource*.repo
```

Node.js 24 normally includes Corepack. Enable it and install the project's pinned pnpm version:

```bash
corepack enable
corepack install --global pnpm@12.29.0
pnpm --version
```

If the Node.js package does not include the `corepack` command, install Corepack through npm:

```bash
npm install --global corepack@latest
corepack enable
corepack install --global pnpm@12.29.0
```

Installing pnpm directly is also supported if Corepack is unavailable:

```bash
npm install --global pnpm@12.29.0
```

Enable the web host services:

```bash
systemctl enable --now nginx firewalld
```

## Install and build

Run the following as root, except where noted:

```bash
useradd --system --home-dir /opt/jmail --shell /usr/sbin/nologin jmail
install -d -o jmail -g jmail /opt/jmail /etc/jmail

# Put a release checkout in /opt/jmail, then give the service account ownership
# so pnpm can create workspace node_modules symlinks and build output.
chown -R jmail:jmail /opt/jmail
cd /opt/jmail
corepack enable
corepack install --global pnpm@12.29.0
sudo -u jmail pnpm install --frozen-lockfile
sudo -u jmail pnpm build
```

Keep the repository's `node_modules` directory after building. The API loads its runtime
dependencies from the pnpm workspace.

## Provision the application database

Use one of the following engines, either locally or on a reachable database host.

### MariaDB 10.11 or later

Start the MariaDB service on the database host and open its administrative SQL shell.
For a local TCP deployment, create the database and application account:

```sql
CREATE DATABASE jmail CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
CREATE USER 'jmail'@'127.0.0.1' IDENTIFIED BY 'replace-with-a-strong-password';
GRANT ALL PRIVILEGES ON jmail.* TO 'jmail'@'127.0.0.1';
```

For a remote database, use the API host as the permitted client address. Select MariaDB
in the wizard or set `DATABASE_URL=mariadb://jmail:password@127.0.0.1:3306/jmail`.
Percent-encode special characters in credentials when entering the URL manually.

### PostgreSQL

For a new local AlmaLinux PostgreSQL server, initialize the service:

```bash
dnf install -y postgresql-server
postgresql-setup --initdb
systemctl enable --now postgresql
```

Enter the PostgreSQL shell as its local administrator:

```bash
sudo -u postgres psql
```

Create the jmail database role and database from the `postgres=#` prompt:

```sql
CREATE ROLE jmail LOGIN PASSWORD 'replace-with-a-strong-password';
CREATE DATABASE jmail OWNER jmail;
\q
```

The API connects over TCP using the password in `DATABASE_URL`. On AlmaLinux, verify that localhost
connections in `/var/lib/pgsql/data/pg_hba.conf` use password authentication. These entries are
suitable:

```text
host    all    all    127.0.0.1/32    scram-sha-256
host    all    all    ::1/128         scram-sha-256
```

Reload PostgreSQL after changing `pg_hba.conf`:

```bash
systemctl reload postgresql
```

Test the new login before configuring jmail:

```bash
psql 'postgresql://jmail:replace-with-a-strong-password@127.0.0.1:5432/jmail'
```

At the resulting `jmail=>` prompt, verify the connection and exit:

```sql
SELECT current_database(), current_user;
\q
```

## Configure the API

For a new deployment, run the wizard as root from the checkout:

```bash
python3 scripts/setup.py --production
```

Choose the database you provisioned above and enter its connection details, the public web URL,
OIDC settings and mail hosts. The wizard generates the session secret and encryption key and
creates an owner-only `/etc/jmail/api.env` for systemd. It exits if the file already exists.
Back up this file along with the database so restored tokens can be decrypted.

### Manual configuration

Alternatively, on a fresh installation, create `/etc/jmail/api.env`, owned by root and readable by the `jmail` group:

```bash
install -m 0640 -o root -g jmail /dev/null /etc/jmail/api.env
```

Start with the API-related values from `.env.example`. A minimal production file resembles:

```dotenv
NODE_ENV=production
API_HOST=127.0.0.1
API_PORT=4000
PUBLIC_URL=https://mail.example.com
DATABASE_URL=postgres://jmail:replace-with-a-strong-password@127.0.0.1:5432/jmail

SESSION_SECRET=replace-with-a-random-string-of-at-least-32-bytes
TOKEN_ENCRYPTION_KEY=replace-with-64-hex-characters

OIDC_ISSUER_URL=https://auth.example.com/realms/jmail
OIDC_CLIENT_ID=jmail
OIDC_CLIENT_SECRET=replace-me
OIDC_REDIRECT_URI=https://mail.example.com/auth/callback
OIDC_SCOPES=openid profile email offline_access

IMAP_HOST=mail.example.com
IMAP_PORT=993
IMAP_SECURE=true
SMTP_HOST=mail.example.com
SMTP_PORT=587
SMTP_SECURE=false

# Optional Rspamd controller for "Report spam" / "Not spam" training:
# RSPAMD_CONTROLLER_URL=http://mail.example.com:11334
# RSPAMD_PASSWORD=replace-with-the-controller-enable_password
```

Generate secrets with:

```bash
openssl rand -hex 32
```

Use one generated value for `SESSION_SECRET` and another for `TOKEN_ENCRYPTION_KEY`. Update the OIDC
client's allowed redirect URIs to include both `OIDC_REDIRECT_URI` and
`${PUBLIC_URL}/api/v1/mobile/callback` for Android sign-in. The imported Keycloak realm
contains localhost development URLs; replace them using
[`packaging/keycloak/README.md`](../packaging/keycloak/README.md).

## Install the API service

The supplied unit assumes the checkout and build output are in `/opt/jmail`:

```bash
install -m 0644 /opt/jmail/packaging/systemd/jmail-api.service \
  /etc/systemd/system/jmail-api.service
systemctl daemon-reload
systemctl enable --now jmail-api.service
```

The service applies pending database migrations before starting the API. Inspect its status and logs
with:

```bash
systemctl status jmail-api.service
journalctl -u jmail-api.service -f
curl http://127.0.0.1:4000/readyz
```

If the service fails to start, first confirm that systemd loaded the current unit and inspect the
full error:

```bash
systemctl daemon-reload
systemctl reset-failed jmail-api.service
systemctl restart jmail-api.service
systemctl status --no-pager -l jmail-api.service
journalctl -u jmail-api.service -b --no-pager -n 100
systemctl cat jmail-api.service
```

The unit runs migrations before starting the API. Reproduce each stage through a temporary systemd
unit so `/etc/jmail/api.env` is parsed as an `EnvironmentFile` rather than sourced as a shell script:

```bash
systemd-run --wait --pipe --collect \
  --uid=jmail --gid=jmail \
  --property=WorkingDirectory=/opt/jmail/apps/api \
  --property=EnvironmentFile=/etc/jmail/api.env \
  /usr/bin/node /opt/jmail/apps/api/dist/migrate.js up
```

Common failures are a missing build under `/opt/jmail/apps/api/dist`, unreadable
`/etc/jmail/api.env`, an invalid `TOKEN_ENCRYPTION_KEY`, or a rejected database login. Check those
directly with:

```bash
namei -l /opt/jmail/apps/api/dist/index.js
test -r /etc/jmail/api.env
sudo -u jmail psql 'postgresql://jmail:replace-with-a-strong-password@127.0.0.1:5432/jmail' \
  -c 'select current_database(), current_user'
```

## Serve the web application

The production SPA is built at `/opt/jmail/apps/web/dist`. Serve it and proxy the same-origin API and
authentication routes to jmail-api. For example, an Nginx server block can contain:

```nginx
server {
    listen 443 ssl http2;
    server_name mail.example.com;

    root /opt/jmail/apps/web/dist;
    index index.html;

    # The built page carries its own script policy; these add what a page
    # cannot declare for itself. Do not repeat add_header inside a location:
    # that would drop the ones set here.
    add_header Content-Security-Policy "frame-ancestors 'self'" always;
    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy same-origin always;
    add_header Strict-Transport-Security "max-age=31536000" always;

    # The spelling dictionaries are plain text and shrink to about a third.
    gzip on;
    gzip_types text/css text/javascript application/javascript application/json application/octet-stream;

    # Email attachments are sent through the JSON compose API. Keep this at
    # least as high as the API body limit, including base64 overhead.
    client_max_body_size 50m;

    location /api/ {
        proxy_pass http://127.0.0.1:4000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }

    location /auth/ {
        proxy_pass http://127.0.0.1:4000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }

    location / {
        try_files $uri $uri/ /index.html;
    }

    # Configure ssl_certificate and ssl_certificate_key for this host.
}
```

Ensure the Nginx worker user can traverse `/opt/jmail` and read `apps/web/dist`. Terminate TLS at the
reverse proxy; production session cookies require HTTPS.

On AlmaLinux with SELinux enforcing, label the built SPA for Nginx and permit the reverse-proxy
connection to jmail-api:

```bash
semanage fcontext -a -t httpd_sys_content_t '/opt/jmail/apps/web/dist(/.*)?'
restorecon -Rv /opt/jmail/apps/web/dist
setsebool -P httpd_can_network_connect 1
firewall-cmd --permanent --add-service=http
firewall-cmd --permanent --add-service=https
firewall-cmd --reload
nginx -t
systemctl reload nginx
```

If SELinux appears to block jmail, keep enforcement enabled and inspect recent denials:

```bash
getenforce
ausearch -m AVC,USER_AVC -ts recent
journalctl -t setroubleshoot --since '10 minutes ago'
```

The API normally runs as an unconfined systemd service and needs no custom SELinux policy. Verify its
process context with:

```bash
ps -eZ | grep jmail
```

Do not use `chcon` for permanent fixes. Use `semanage fcontext` followed by `restorecon`, as shown
above. If the audit log shows a denial not covered by the Nginx settings, generate a small local
policy only after reviewing it:

```bash
ausearch -m AVC -ts recent --raw | audit2allow -M jmail-local
semodule -i jmail-local.pp
```

Remove a local policy if it grants more access than intended:

```bash
semodule -r jmail-local
```

## Rspamd spam reporting

When a user clicks **Report spam**, jmail moves the message to their Junk folder and POSTs the raw
message to the Rspamd controller's `/learnspam` endpoint. **Not spam** moves it back to the Inbox
and POSTs it to `/learnham`. Each request carries the user's address in the `Deliver-To` header,
so per-user Bayes works when the classifier has `per_user = true`. Messages Rspamd has already
learned (HTTP 208) count as success. If learning fails, the move still happens and the user sees a
warning.

On the mail host, make the controller reachable from the API host and set a write password in
`/etc/rspamd/local.d/worker-controller.inc`:

```
bind_socket = "0.0.0.0:11334";   # or a private address / reverse proxy
enable_password = "$2$...";      # generate with: rspamadm pw
```

Set `RSPAMD_CONTROLLER_URL` and `RSPAMD_PASSWORD` (the plain-text password) in
`/etc/jmail/api.env`, then restart `jmail-api.service`. Firewall port 11334 so only the API host can
reach it. As an alternative to the password, add the API host to the controller's `secure_ip`.

The **Admin** page shows the controller's statistics since Rspamd last started: scanned messages,
spam rate, per-action counts, message rate over the last day/week/month/year (`/graph`), the
symbols that fire most (`/counters`), Bayes statfiles, the most recently scanned messages
(`/history`), and a paged list of rejected messages, 50 per page. Rejects come from the same
history, so the list only reaches back as far as the controller keeps it (200 rows by default;
raise `nrows` in the `history_redis` module to keep more). These are read-only endpoints, so if you only want the statistics, the controller's
read-only `password` is enough; learning from **Report spam** needs the `enable_password`. Recent
history includes message IDs and client IPs of all scanned mail, so the page is limited to admins.

Learning happens only when messages are reported through jmail. Training from other IMAP clients
that move mail into Junk needs Rspamd's own IMAPSieve integration (`rspamc learn_spam`) on
Dovecot. If you add it, expect messages reported in jmail to be submitted twice. Rspamd ignores the
second submission as already learned.

If you are migrating from SpamAssassin, remove the old `jmail-agent` service, its sudoers file, and
the SpamAssassin IMAPSieve rules from Dovecot.

## Mail aliases (optional)

If Postfix looks up `virtual_alias_maps` in a PostgreSQL `public.aliases` table, jmail can manage it:
users under **Settings → Aliases**, admins under **Aliases** in the account menu. The table is
expected to look like this, and jmail doesn't create or migrate it:

```sql
CREATE TABLE public.aliases (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source TEXT NOT NULL,
    destination TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (source, destination)
);
```

Give jmail its own role with access to that table only (run as the PostgreSQL administrator, for
example `sudo -u postgres psql mailrouting`):

```sql
CREATE ROLE jmail_aliases LOGIN PASSWORD 'replace-with-a-strong-password';
GRANT CONNECT ON DATABASE mailrouting TO jmail_aliases;
GRANT USAGE ON SCHEMA public TO jmail_aliases;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.aliases TO jmail_aliases;
```

If the database is on another host, also allow the role in its `pg_hba.conf`. Then add to
`/etc/jmail/api.env` and restart `jmail-api.service`:

```dotenv
ALIASES_DATABASE_URL=postgres://jmail_aliases:replace-with-a-strong-password@127.0.0.1:5432/mailrouting
ALIAS_DOMAINS=example.com
# ALIAS_RESERVED=billing,carol@example.com
```

Percent-encode special characters in the password (`#` is `%23`, `/` is `%2F`, `@` is `%40`). A
password that works in a Postfix `.cf` file may not work here unchanged, because Postfix doesn't
read it as part of a URL. If you reuse Postfix's own role, it needs the `GRANT`s above too: lookups
only require `SELECT`. If the server requires TLS, add `?sslmode=require` to the URL.

A user's aliases are the rows whose `destination` is their own address. Users can add, turn on or
off, and delete those; they can't choose another destination. Admins can set any source and
destination, including `@example.com` catch-alls. All changes are in the audit log.

Postfix consults aliases before mailboxes, so an alias for someone else's address would divert
their mail. Users therefore can't claim an address that belongs to a jmail user, that appears
anywhere in the alias table, or that is a role address such as `postmaster` or `admin`. **jmail
only knows about users who have signed in at least once.** List other mailboxes in `ALIAS_RESERVED`,
as full addresses or as local parts that apply to every domain.

Users can turn an alias back on after an admin turns it off. To withdraw one for good, delete it
and add the address to `ALIAS_RESERVED`.

## Mailbox troubleshooting

Successful browser login only confirms that jmail can authenticate with Keycloak. Loading folders
and sending mail additionally require Dovecot and Postfix to accept the same Keycloak access token
for the user's email address.

Verify the configured endpoints and watch all relevant logs while reproducing the failure:

```bash
grep -E '^(IMAP|SMTP)_' /etc/jmail/api.env
journalctl -f -u jmail-api.service -u dovecot.service -u postfix.service
```

See [`packaging/dovecot/README.md`](../packaging/dovecot/README.md) for connectivity, mailbox-user,
XOAUTH2, Keycloak token, and Postfix SASL checks.

## Updating

After placing the new release in `/opt/jmail`, run:

```bash
chown -R jmail:jmail /opt/jmail
cd /opt/jmail
sudo -u jmail pnpm install --frozen-lockfile
sudo -u jmail pnpm build
systemctl restart jmail-api.service
```

The restart applies any pending migrations through the unit's `ExecStartPre` command.

Releases that add user settings, notification sounds and calendar reminders create the
`notification_sounds` and `calendar_reminder_state` tables and add `calendar_events.reminder_minutes`
(migrations `1700000005000` and `1700000006000`). Users' existing "messages per page" choice moves
from the browser to the server the first time they open jmail after the upgrade. Uploaded sounds
are stored in the database, at most 10 per user and 512 KB each.

Conversations add the `mail_thread_indexes` table (migration `1700000007000`). It holds what grouping
needs from each message (subject, date, ids and addresses, no bodies), encrypted with
`TOKEN_ENCRYPTION_KEY`, so that new sessions and restarts don't read whole folders again. The table can
be emptied at any time while the API is stopped: jmail rebuilds it from the mailbox.

OpenPGP adds the `pgp_keys` table (migration `1700000008000`) with users' public keys and their
password-protected private keys. Include it in database backups: without the private key, or without
its password, which jmail never receives, encrypted mail can't be read again. Browsers contact the
keyservers directly, so a `connect-src` policy added in front of jmail must allow them.

### Upgrading a host installed on Node.js 22 and pnpm 9

Current releases require Node.js 24 and pnpm 12. The lockfile is written by pnpm 12, so
`pnpm install --frozen-lockfile` fails under pnpm 9. Before running the update commands above,
move the host to the new toolchain:

```bash
dnf remove -y nodejs
curl -fsSL https://rpm.nodesource.com/setup_24.x -o /tmp/nodesource_setup.sh
bash /tmp/nodesource_setup.sh
dnf clean all
dnf install -y nodejs
node --version   # must print v24.x or newer

corepack enable
corepack install --global pnpm@12.29.0
pnpm --version   # must print 12.29.0
```

Because pnpm's on-disk layout changed between major versions, remove the old dependency tree once
before installing:

```bash
cd /opt/jmail
find . -name node_modules -type d -prune -exec rm -rf {} +
```

Then run the update commands above. Notes on this upgrade:

- pnpm 10 and later only run dependency install scripts that are allowed in `pnpm-workspace.yaml`
  (`allowBuilds`). The repository already allows `esbuild`; no action is needed unless
  `pnpm install` reports other ignored builds.
- No environment changes are required. If you set `CORS_ORIGINS`, the API still allows `GET`,
  `HEAD`, `POST`, `PUT`, `PATCH` and `DELETE` from those origins.
