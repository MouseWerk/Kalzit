## Improved

- Members shows where each membership comes from: an invitation, added by hand, SCIM, or a group of a sign-in provider, and a role lowered by hand with the role the group would give.
- What an organization decides by hand now holds against group mappings: someone removed (or who left) stays out at their next sign-in while the same groups lead in, and a role lowered by hand stays until the person's groups change. "With removed people" in Members lists them, with "Readmit".
- "IdP decides" manages only what it created: a membership or team place given by hand or by invitation stays when the group goes, with the role given by hand.
- Teams can follow groups of a sign-in provider ("Groups from sign-in" on the team page). Server admins choose the providers each organization may use under Organizations > Team groups. A link leads members into the team and out with the group; it gives no role in the organization.
- A team's members show where each one comes from: added by hand (by whom and when), through a group, or both, with a count of each under the list.
- Sign-ins, directory syncs and registrations write the memberships they change into each organization's own audit log, and a moved group mapping shows in the log of both organizations.
- The SCIM card says when the token's creator is no longer an admin of the organization; admins and owners get a mail about it once.
- Administration > Server > Users filters by sign-in (password or a provider) and sorts by name, newest or last active.

## Fixed

- An invitation whose custom role gives more than when it was made is refused with "invite again", instead of giving more than the inviter chose.
- Approving a registration into another organization checks that organization's password sign-in and the allowed domains again.
- A team joined by accepting an invitation is in the team changes of the audit log.
