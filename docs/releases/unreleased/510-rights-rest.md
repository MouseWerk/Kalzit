## Improved

- Verwaltung > Regeln für Konten: new accounts made by a server admin join a chosen organization with a chosen role, and the page says that only server admins create organizations.
- The dialog for a new user offers an organization and a role, so the account joins at once. When the organization of the rule for new accounts is full, the account is made without it and the notice says so.
- Deleting a role that people or teams still have moves them to another role instead of refusing.
- Konto > Rechte lists the permissions you do not have; "Warum nicht?" names the roles that give each one (custom roles by name for those who may read the roles, otherwise as a count).
- "Warum darf ich das?" says when the access comes from being a server admin.
- The members list offers only what you may really do with each person, and marks members who are server admins.
- Changing your own role or removing yourself asks first and says what you may lose; afterwards the page follows your new rights.
- The audit log of an organization filters what server admins did there without being members.
- Locked accounts show a "Gesperrt" badge, and unlocking can be undone.
- Each role shows who has it (members, teams and service accounts), and a server admin can change or remove a role from an account's page.
- A team's page has an "Einstellungen" card: name, contact email, and a start dashboard and time zone for members who chose none themselves. Renaming moved there from the "..." menu.

## Fixed

- Every refused member change now says why: the last owner, a group mapping that decides the role, or a person who is already a member, instead of always naming the last owner.
- Konto shows a custom role by its name instead of its id.
- After a change of rights, buttons follow what you may do now without reloading the page.
