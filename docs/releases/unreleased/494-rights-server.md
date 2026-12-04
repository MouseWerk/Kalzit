## Improved

- Server admins can work in every organization with full access, without joining it. Their session needs a confirmed second factor for this, and changes to members, roles, teams, access, invitations and service accounts there ask for a confirmation from the last 10 minutes. A server admin who is a member there below owner gets the same full access.
- Everything a server admin does in an organization this way appears in that organization's audit log, marked as done by a server admin; the log can be filtered for it and the CSV export has a column for it.
- Granting and taking away server admin show in the audit log as entries of their own.
- Making someone a server admin, creating a server admin and setting another person's password ask for your second factor, confirmed within the last 10 minutes. A server admin without a second factor sets one up first.
- Reports, public links and snapshots a server admin created in an organization keep running as long as the account is an active server admin.
- API tokens change members, roles, teams, access and invitations only when their service account has the new permission "Automate rights"; owners have it.

## Fixed

- Sign-in group mappings no longer change or remove a server admin's membership, as SCIM already did not.
- A server admin can add an existing account to a further organization directly. In an organization where they are a member themselves, also as owner, they invite people from elsewhere like everyone else.
- The first owner a server admin picks for a new organization now has to meet that organization's sign-in rules when entering it.
