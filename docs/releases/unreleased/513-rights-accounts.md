## Improved

- Server admins open each organization from Verwaltung > Server > Organisationen: an overview with owners, content, sign-in rules and public links, and tabs for members, teams, roles, settings, quotas and the audit log. "Organisation öffnen" switches into it.
- Server admins can delete an account on its page in Verwaltung > Server > Benutzer: type its email address and confirm with your second factor, and pick a person in each organization who takes over its dashboards, saved analyses, reports and links. The last owner of an organization, the last server admin, the emergency admin and your own account are kept, with the reason and what to do first. The audit log keeps the entries and shows "gelöschtes Konto".
- Server admins can change an account's email address: the person confirms the new address with a link (24 hours); until then the old address stays and gets a message about the change. Addresses that SCIM or a directory manage say where to change them.
- Accounts can be marked as technical accounts. They no longer appear when you pick people (access, teams, report recipients), and only those who manage members see them in the member list, marked "Technisch".
