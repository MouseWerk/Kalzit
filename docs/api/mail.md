# Mail API: mail server, invitations, password reset

The mail server Kalzit sends with, invitations to an organization and password links. Implemented
in `server/src/routes/{mail,invitations,password_reset}.rs` and `server/src/mail/`; the design is
in `docs/ARCHITECTURE.md` ("Mail, invitations and password reset"). The conventions of
docs/api/access.md apply (paths under `/api`, errors, paging, `429` with `Retry-After`).

## Links

Invitation and password links carry a random 256-bit token (43 characters, base64url) in the
fragment: `<server.public_url>/invite#<token>` and `<server.public_url>/reset-password#<token>`.
Browsers never send a fragment to a server, so the token stays out of access logs, proxies and
`Referer`; the page sends it in a request body. The database holds only the token's SHA-256; no
token is ever written to a log or the audit log.

Links are built from `server.public_url` only. Without it no link is made: invitations answer
`409 conflict` with reason `mail.public_url_missing`, and password links are unavailable.

## Look

Every mail Kalzit sends uses one frame (`server/src/mail/templates.rs`, board
`docs/design/blueprint/Mails.dc.html`): a header with the mark and the product name, a word for
the kind of mail, one heading, short paragraphs, facts as a two-column list, at most one button
with the same link as text below it, a box with how long a link works and what to do when it was
not you, and a footer of three lines (why you get the mail, who sent it, that it came
automatically). Alert and report mails still use their own layout until they move onto it.

- Parts: `multipart/alternative` with the text part (UTF-8, wrapped at 72 characters, links never
  broken, the footer after the signature line `-- `) and the HTML part. The image in the header
  travels inside the mail next to the HTML (`multipart/related`, `Content-ID: <mark@kalzit>`,
  `Content-Disposition: inline`), so text-only clients never show it.
- Nothing loads from the network: system fonts, no remote images or style sheets, no tracking
  pixels or link parameters; every link points to `server.public_url`.
- The HTML is light with all colors inline; a dark version is added for clients that read
  `prefers-color-scheme`, and below 480 px the layout becomes one column with a full-width button.
- Product name: `appearance.product_name` stands in the header, the subjects and the text; under a
  name of its own the footer says once that it runs on Kalzit.
- Header image: the server's logo when it is a PNG or JPEG of at most 64 KB, else Kalzit's mark
  (a logo a mail cannot carry leaves the name alone). The server setting `mail.mark_image`
  (default on, Settings > Email) turns the image off; then the name stands alone as text.
- Button: the server's accent (`appearance.accent`) when its label keeps 4.5:1 in the light and
  the dark version, else Sunstone copper.

## Mail server (server administrators)

| Method and path | What |
|---|---|
| `GET /admin/mail` | The settings in force: `{settings, hasPassword, source, editable, version, publicUrl}` |
| `PUT /admin/mail` | Save `{settings, password?, version}` after a check; `settings: null` removes the mail server |
| `POST /admin/mail/test` | Send a test mail `{settings?, password?, to}` with the values given (or those in force) |

`settings` is `{host, port, security, username, fromName, fromAddress, replyTo}`; `security` is
`starttls`, `tls` or `none` (plain SMTP for a trusted relay in the own network, never upgraded
with STARTTLS); `port` 0 takes the usual port of `security` (587, 465, 25). `source` is
`default` (no mail server), `database` (this page), `file` or `environment` (`[smtp]` in
`kalzit.toml`, `KALZIT_SMTP_*`); from the file or the environment `editable` is false and `PUT`
answers `409 conflict` with `mail.set_in_file`.

The fields depend on each other, so a save is one step: every field is checked, then the server
is connected to and signed in to (nothing is sent), and the first problem is answered as
`422 validation` with `field` and `reason`. Only then are the settings stored, versioned like
other settings (`409 version_conflict` with `current` when someone saved in between) and
audited as `mail.settings_changed` (host, port, encryption, `encrypted` false for `none`, whether
there is a sign-in and whether a password changed).

`password`: left out keeps the stored password, but only while host, port and user name stay the
same, so a changed host cannot carry it elsewhere (else `mail.password_required`); `""` clears
it. The password is stored encrypted with the secrets key (`server_secrets`), never answered.

The mail server is a target like a data source: its address is resolved and checked once against
the target policy (`datasources.allowed_targets`, metadata addresses, Kalzit's own listeners and
database are refused with the `target.*` reasons) and that address is connected to. With
`starttls` and `tls`, credentials only go over TLS and a certificate the platform does not trust is
refused. `none` speaks plain SMTP to any host and port and never sends STARTTLS, even when the
server offers it; mails, addresses and a sign-in (when a user name is set) travel unencrypted.
The settings page warns about it; it is meant for a relay in the own network.

The test mail answers `{reply, elapsedMs, tls, certificateNotAfter}`: the server's last answer
(`250 2.0.0 OK`), the time it took, `TLS 1.3` or `null`, and when the server's certificate
expires. Test mails count against the connection test limit of the administrator.

## Invitations (`users:invite`)

| Method and path | What |
|---|---|
| `GET /orgs/{orgId}/invitations` | Open invitations (pending and expired), newest first, `Page<Invitation>` |
| `POST /orgs/{orgId}/invitations` | Invite `{emails, role, teamId?}`; `201 {items: [{invitation, link}], mailed}` |
| `GET /orgs/{orgId}/invitations/{id}/link` | The link of a pending invitation to pass on (`delivery` `none`) again `{link, expiresAt}` |
| `POST /orgs/{orgId}/invitations/{id}/resend` | A new link, seven days from now; the old link stops working; `{invitation, link}` |
| `DELETE /orgs/{orgId}/invitations/{id}` | Revoke (pending) or remove (expired); its link then answers like an unknown one |

`Invitation`: `{id, email, role, teamId, teamName, invitedByName, createdAt, expiresAt, state,
delivery, deliveryDetail, deliveredAt}`; `state` is `pending` or `expired`, `delivery` is `none`
(no mail server: the admin copies the link), `pending`, `sent` (the mail server took it) or
`failed` with the server's answer in `deliveryDetail`.

- One request invites 1 to 50 addresses, all or none: an address that is not complete, already a
  member or already invited (pending) is answered with `field` `emails` and the `email` param.
  An expired invitation of the address is replaced.
- The role must be one the caller holds entirely (`403 forbidden` otherwise); a team needs
  `teams:members` and must belong to the organization.
- With a mail server, the mails go out after the invitations are stored; `link` is `null`. When
  the server itself fails, the rest of the batch is marked with the same answer. Without one,
  `link` holds each link for the admin to pass on.
- A link works for seven days and once. A link to pass on (no mail server, `delivery` `none`) is
  also kept encrypted with the secrets key while pending, so `GET .../link` can show it again;
  accepting or expiry clears it. A link that went by mail is never shown again: `GET .../link`
  answers `409 conflict` `mail.invite_link_by_mail`; send it again instead.
- Copying, sending again and revoking need everything the invitation hands out (its role and its
  team's roles), like inviting. A team brings the guards of adding a team member: the team's
  roles, and for a team with team spaces or team-only content only its maintainers or org admins
  (audited as `team_space.admin_access`).
- Invitations count per organization: 100 addresses (new or sent again) per hour, then
  `429 rate_limited` `mail.invite_limit`.
- Audit: `invitation.created`, `invitation.resent`, `invitation.revoked`, `invitation.link_copied`,
  `invitation.delivery_failed` (the server's answer, addresses removed), `invitation.accepted`.
- Invitations of another organization answer `404 not_found`.

### Accepting (no session needed)

| Method and path | What |
|---|---|
| `POST /auth/invitation` | `{token}`: what the invitation page shows |
| `POST /auth/invitation/accept` | `{token, name?, password?}`: join; answers the user like `GET /me` |

`POST /auth/invitation` answers `{orgName, inviterName, email, role, roleName, teamName,
expiresAt, state, accountExists, signedInAs, password, sso}`; `state` is `valid`, `expired` or
`accepted`. A revoked or unknown token answers `404 not_found` with `mail.invite_invalid`, the
same for both, so valid links cannot be guessed. `sso` lists the enabled single sign-on
providers (`{id, name}`, `id` being the provider's slug for `/auth/sso/{slug}/start`); signed in
through one with the invited address, the person accepts with the token alone. `password` is
`false` while password sign-in is off for the server or the organization (docs/api/sso.md); then
accepting with a password answers `403 forbidden` with `sso.password_sign_in_off`.

Accepting:

- without a session and without an account for the address: `name` and `password` (the password
  policy of every account) make the account and the membership with the invitation's role and
  team; then the sign-in rules of every session apply: the answer is the user with a session
  (`Set-Cookie`), or, when the server or the organization requires a second factor, the sign-in's
  second step (`{secondFactor}` with `setup: true`, docs/api/access.md) and no session until it is
  set up;
- with an account for the address: `409 conflict` `mail.invite_account_exists`; sign in, then
  accept with the token alone;
- signed in as the invited address (in any form of an internationalized domain: Unicode, NFC or
  NFD, or ASCII; the same comparison finds an existing account): joins with the token alone; the session stays, unless the
  organization requires a second factor the account does not have: then the session ends and the
  answer is the second step (`{secondFactor}` with `setup: true`), the membership applying from the
  next session; a link that went by mail also confirms the account's address;
- an account made from a link that went by mail has its address confirmed; one made from a link
  an admin passed on starts unconfirmed (`emailConfirmed: false` in `GET /me`, see "Email
  confirmation"); `invitation.accepted` records `viaCopiedLink` and pairs with
  `invitation.link_copied` by the invitation id;
- signed in as another account: `409 conflict` `mail.invite_other_account`;
- expired: `mail.invite_expired`; accepted already: `mail.invite_used`;
- the invited role gives more permissions now than when the invitation was made (a custom role
  widened since): `409 conflict` `mail.invite_outgrown`, "Einladung nicht mehr gültig, bitte neu
  einladen"; the inviter's permissions bound what the invitation gives. An invitation made through
  server-admin reach counts as holding every role. Invitations made before 0.8.4 are not checked.

Accepting an invitation with a team writes `team.member_added` in the organization too, with
`via: "invitation"` and the invitation's id.

An invitation stores its link as a hash. So that an admin can copy a link again ("Link kopieren"),
a copy of the link is kept sealed with the server's secrets key (`token_key_id`, `token_nonce`,
`token_ciphertext`); it is deleted when the invitation is accepted, revoked or expires, and it is
never in a backup without that key.

## Password reset

| Method and path | Access | What |
|---|---|---|
| `GET /auth/password-reset` | public | `{available}`: a mail server and `server.public_url` are set |
| `POST /auth/password-reset` | public | `{email}`: `202 {accepted: true}`, always the same |
| `POST /auth/password-reset/inspect` | public | `{token}`: `{email, expiresAt}` |
| `POST /auth/password-reset/complete` | public | `{token, password}`: `204` |
| `POST /orgs/{orgId}/members/{userId}/password-link` | `users:write` | Send the member the link; answers like a test mail |

- Asking answers `202` with the same body whether or not an account has the address; the lookup,
  the link and the mail run after the answer, so its timing tells nothing either. Accounts that
  sign in without a password of Kalzit's own get a mail saying where their password lives;
  disabled accounts get nothing. Without a mail server: `409 conflict` `mail.reset_unavailable`
  (an admin sets a new password in Verwaltung > Benutzer).
- Requests are limited per client address (10 per 15 minutes; IPv4 per address, IPv6 per /64) and
  per network (30 per 15 minutes; /24, /48): `429 rate_limited` alike for every address. Mails go
  to one address at most 3 times per hour, whether or not an account has it; beyond, the answer
  stays `202` and only the mail is left out (nobody can block a person's reset by asking for
  their address), and the request does not count against the client's budgets.
- A link works for 60 minutes and once; a newer link replaces an older one, and a link stops
  working when the password changed some other way or the account's address changed. Such links,
  used, expired and unknown ones all answer `404 not_found` with `mail.reset_invalid`. Unknown
  tokens (invitation and password links) count against the client address: 20 per 15 minutes.
- Completing sets the password (policy of every account), ends every session of the account
  (always: whoever knew the old password or held a session is out), clears the account's failed
  sign-ins and confirms its address (the link came by mail). A second factor is never changed.
- The admin's link: only for a member whose role the admin holds entirely, with a password of
  Kalzit's own (else `mail.reset_password_elsewhere`), and only by a server admin to a server
  admin; at most 5 per member per hour, a budget apart from the requests anyone can make.
- Audit: `auth.password_reset_requested` (account id, or the admin as actor),
  `auth.password_reset_completed` (account id, sessions ended).

## Email confirmation

| Method and path | Access | What |
|---|---|---|
| `POST /me/email-confirmation` | signed in | Mails the user's own address a link (24 hours, once); answers like a test mail |
| `POST /me/email-confirmation/confirm` | signed in | `{token}`: confirms the address of the signed-in account the link was made for; `204` |

Confirming needs a session of the account the link was made for: a link proves only that someone
reads the mailbox, so someone who made an account for another person's address cannot have that
person confirm it. Another account's link answers like an unknown one. The page behind the link
sends the person to sign in first (the token waits in the tab), names the account and confirms on
an explicit click.

An account whose address is unconfirmed (made from a copied invitation link) is not added to an
organization by address (`POST /orgs/{orgId}/members` answers `409 conflict`
`members.invite_instead`, as for any account that cannot be added directly) until its owner
confirms it. Single sign-on must never link a provider's
identity to an account by email unless the address is confirmed: `sso::signin` checks
`users.email_confirmed` of the account it found by email before it links one.
Without a mail server: `mail.reset_unavailable`. Unknown, used or expired links answer
`404 not_found` `mail.confirm_invalid` and count against the client address. Audit:
`user.email_confirmation_requested`, `user.email_confirmed`.

A new address a server admin asks for (`POST /admin/users/{userId}/email`, docs/api/access.md,
"A new address") uses the same page and route: its link goes to the new address (24 hours, once,
only for that account's session) and the old address gets a message about the change, without a
link. Confirming it sets the new address; until then the old one stays. Audit
`user.email_changed`.

## Self-registration

Off by default. With `registration.enabled` a person creates an account on the sign-in page: the
address is confirmed by mail, then the account is made at once or, with
`registration.require_approval` (the default), after a server admin approved it. New accounts
join `registration.default_org` with `registration.default_role` (`viewer` or `editor`, never
more) and sign in with their password like every account; a second factor the server or the
organization requires is set up at the first sign-in. Settings (server, undo, lockable by
`KALZIT_SETTING_*`):

| Key | Default | Meaning |
|---|---|---|
| `registration.enabled` | `false` | Self-registration on or off. |
| `registration.allowed_domains` | `[]` | Lowercase domains (IDN in its `xn--` form) whose addresses may register; without one nobody can register. |
| `registration.default_org` | `""` | The id of the organization new accounts join; without one nobody can register. |
| `registration.default_role` | `"viewer"` | `viewer` or `editor`. |
| `registration.require_approval` | `true` | A server admin approves each confirmed registration. |
| `registration.max_per_ip_hour` | `5` | Starts per client address (IPv4 per address, IPv6 per /64) and hour. |
| `registration.max_per_email_day` | `3` | Starts per email address and day. |
| `registration.max_per_server_day` | `50` | Starts on the whole server per day. |

| Method and path | Access | What |
|---|---|---|
| `GET /auth/registration` | public | `{available, requiresApproval, allowedDomains}`: the sign-in page offers "Create account" when `available` (on, at least one allowed domain, a tested mail server and `server.public_url` are set, the default organization exists and lets its members sign in with a password) |
| `POST /auth/registration` | public | `{email, language?}`: `202 {accepted: true}` |
| `POST /auth/registration/confirm` | public | `{token, name, password}`: the link's token, the account's name and password (policy of every account); `{status}`, `approved` (the account exists, sign in) or `pending` (an admin decides) |
| `GET /admin/registrations?status=&limit=&cursor=` | server admin | `Page<Registration>`, newest first; `status` is `unconfirmed`, `pending`, `approved` or `rejected` |
| `POST /admin/registrations/{registrationId}/approve` | server admin | `{orgId?, role?}` (else the defaults): makes the account; the person gets a mail |
| `POST /admin/registrations/{registrationId}/reject` | server admin | Rejects a pending or unconfirmed registration; no mail |

`Registration`: `{id, email, name, status, orgId, role, userId, createdAt, expiresAt,
confirmedAt, decidedAt, decidedBy}`. Neither the password hash nor the link's token is ever sent.

- Starting checks, in this order: available (`409 conflict` with `signup.disabled`,
  `signup.no_domains`, `signup.mail_unavailable`, `signup.no_organization` or `signup.password_sign_in_off`), the
  address (`422 validation` on `email`), its domain (`403 forbidden` `signup.domain_not_allowed`
  on `email`), then the budgets per client
  address, per email address and for the server (`429 rate_limited` `signup.too_many`). Past these the answer is `202` with the same
  body whether or not an account has the address. Starting takes no name and no password: whoever starts a registration need not own the address,
  so the person who opens the link in the mailbox chooses both. A registration started for someone
  else's address therefore gains nothing; a newer start only replaces an unconfirmed one, and the
  lookup, the registration and the mail run after the answer. An address
  that has an account, or that an admin declined in the last 30 days (in any of its forms, as
  `routes::email_key` compares them), gets no mail. A newer start
  replaces an unconfirmed one of the same address.
- The link (`<server.public_url>/register#<token>`) works for 24 hours and once; only its SHA-256
  is stored. Unknown, used and expired links answer `404 not_found` `signup.invalid_link` and
  count against the client address like password links (20 per 15 minutes). Confirming checks
  availability and the domain again, then the name and the password, and only then hashes it. With approval, server admins get a mail that a registration
  waits (no address in it); it waits 14 days, then it expires.
- Approving checks that no account got the address meanwhile (`409 conflict`
  `signup.account_exists`); the membership counts as consented
  (`joined_by = registration`), so the organization's sign-in rules apply at the sign-in. The
  password hash is cleared once the account exists or the registration is rejected. Unconfirmed
  and pending registrations go when they expired, decided ones after 30 days; a declined address
  cannot register again for those 30 days.
- Audit: `auth.registration_started`, `auth.registration_confirmed`, `auth.registered` (made
  without approval), `auth.registration_approved`, `auth.registration_rejected`; registration and
  account ids, organization and role, never the address or the name.
## Second factor notices

Changes of a person's second factor (changed, reset by an admin, locked after wrong codes, a
recovery code used) are mailed to them in their language when a mail server is set up
(`auth::second_factor::notify`), in the background; without one the audit log is the record.

## Retention

An hourly job (on one server only when several share the database) deletes used or expired
password and confirmation links a day after they ended, accepted invitations after 30 days and
expired ones after 90, and clears the sealed copies of expired invitation links at once.

## Reasons

As in docs/api/datasources.md, "Reasons": `reason` and `params` next to `code`, translated by the
UI, with `message` as the English fallback. The mail server is a target: refusals of its address
use the `target.*` reasons of the data sources.

| Reason | Params | When |
|---|---|---|
| `mail.host_invalid` | | the host is not a host name or address |
| `mail.port_invalid` | | the port is 0 after normalizing |
| `mail.port_speaks_tls` | | port 465 with STARTTLS |
| `mail.port_speaks_starttls` | `port` | port 25 or 587 with TLS |
| `mail.username_invalid` | | the user name is too long or has control characters |
| `mail.from_name_invalid` | | the sender name has more than 100 characters or control characters |
| `mail.address_invalid` | `email` (invitations) | not a complete email address |
| `mail.password_invalid` | | the password is too long or has control characters |
| `mail.password_required` | | a user name without a password for this server and user |
| `mail.set_in_file` | | the mail server comes from `kalzit.toml` or the environment |
| `mail.not_configured` | | no mail server is set up |
| `mail.connection_lost` | `detail` | the connection broke |
| `mail.no_answer` | | the server did not answer in time |
| `mail.no_greeting` | `port` | STARTTLS chosen, but the port sent no greeting (it speaks TLS directly) |
| `mail.not_smtp` | | the port does not speak SMTP |
| `mail.refused` | `reply` | the server refused the connection or the greeting |
| `mail.starttls_missing` | `reply`? | the server does not offer or refused STARTTLS |
| `mail.tls_failed` | `detail` | the TLS handshake failed, or data came before TLS |
| `mail.certificate_invalid` | `detail` | the server's certificate is not trusted |
| `mail.auth_unsupported` | | the server offers no sign-in, or neither PLAIN nor LOGIN |
| `mail.auth_rejected` | `reply` | user name or password refused |
| `mail.auth_required` | `reply` | the server wants a sign-in |
| `mail.sender_rejected` | `reply` | the sender address was refused |
| `mail.recipient_rejected` | `reply` | the recipient was refused |
| `mail.address_not_ascii` | | an address beyond ASCII to a server without SMTPUTF8 |
| `mail.message_rejected` | `reply` | the server refused the message |
| `mail.public_url_missing` | | `server.public_url` is not set |
| `mail.invite_count` | `max` | no address, or more than `max` |
| `mail.invite_already_member` | `email` | the address is a member |
| `mail.invite_pending` | `email` | the address has a pending invitation |
| `mail.invite_expired` | | the invitation expired |
| `mail.invite_link_by_mail` | | the invitation's link went by mail and is not shown again |
| `mail.invite_limit` | `max` | the organization sent `max` invitations in the last hour |
| `mail.email_confirmed_already` | | the address is confirmed already |
| `mail.confirm_invalid` | | the confirmation link is used, expired, replaced or unknown |
| `mail.invite_link_unavailable` | | the link cannot be shown again (the secrets key changed); resend |
| `mail.invite_role_gone` | | the invitation's role was deleted |
| `mail.invite_invalid` | | the link was revoked or never existed |
| `mail.invite_used` | | the invitation was accepted already |
| `mail.invite_outgrown` | | `409`: the invited role has grown since the invitation; invite again |
| `mail.invite_other_account` | | signed in with another account |
| `mail.invite_account_exists` | | the address has an account: sign in to join |
| `mail.reset_unavailable` | | no mail server or no public address |
| `mail.reset_invalid` | | the password link is used, expired, replaced or unknown |
| `mail.reset_password_elsewhere` | | the account has no password of Kalzit's own |
