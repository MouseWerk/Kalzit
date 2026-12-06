//! Group mapping (docs/api/sso.md, "Model"): the groups a provider sends become memberships in
//! organizations and teams. `resolve` decides; `apply` writes it at a sign-in. Shared by every
//! provider kind (OIDC now, SAML and LDAP later).

use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;
use serde_json::{Value, json};

use crate::error::ApiResult;

/// The roles a mapping may give, lowest first.
pub const MAPPABLE_ROLES: &[&str] = &["viewer", "editor", "admin"];
/// The roles the unmapped rule may give.
pub const DEFAULT_ROLES: &[&str] = &["viewer", "editor"];

/// The rank of a built-in role; custom roles have none (mappings leave them alone).
pub fn rank(role: &str) -> Option<u8> {
    match role {
        "viewer" => Some(1),
        "editor" => Some(2),
        "admin" => Some(3),
        "owner" => Some(4),
        _ => None,
    }
}

#[derive(Clone, Debug, PartialEq, Eq, sqlx::FromRow)]
pub struct Rule {
    pub id: String,
    pub group_name: String,
    pub org_id: String,
    pub team_id: Option<String>,
    pub role: String,
    pub idp_decides: i64,
    /// A team-only link an organization made itself (team sync): leads members of the organization
    /// into the team, never into a role or the organization.
    pub team_only: i64,
}

/// What happens to people without a matching group.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Unmapped {
    pub refuse: bool,
    pub org_id: Option<String>,
    pub role: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrgOutcome {
    pub org_id: String,
    pub role: String,
    /// The group the role came from; `None` for the default role.
    pub group: Option<String>,
    /// Teams, each with whether an "IdP entscheidet" mapping gave it.
    #[serde(skip)]
    pub teams: BTreeMap<String, bool>,
    pub idp_decides: bool,
    pub default: bool,
    /// Every matching group that leads into the organization; empty for the default role.
    #[serde(skip)]
    pub groups: BTreeSet<String>,
    /// Per team, the matching groups that lead into it.
    #[serde(skip)]
    pub team_groups: BTreeMap<String, BTreeSet<String>>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Outcome {
    pub refused: bool,
    pub orgs: Vec<OrgOutcome>,
    /// Team-only links (team sync) that match, per organization and team, with their groups. They
    /// take members of the organization into the team; they never make anyone a member.
    pub team_links: BTreeMap<(String, String), BTreeSet<String>>,
}

impl Outcome {
    /// Gives nothing and takes away what the provider decided before.
    pub fn revoke() -> Self {
        Self { refused: true, ..Self::default() }
    }
}

/// The memberships `groups` give under `rules` (the rules of the provider the person signed in
/// through): per organization the highest mapped role, teams added up; an organization is
/// "IdP entscheidet" when one of its matching rules is.
pub fn resolve(rules: &[Rule], groups: &[String], unmapped: &Unmapped) -> Outcome {
    let mut orgs: BTreeMap<&str, OrgOutcome> = BTreeMap::new();
    let mut team_links: BTreeMap<(String, String), BTreeSet<String>> = BTreeMap::new();
    for rule in rules.iter().filter(|r| groups.contains(&r.group_name)) {
        if rule.team_only != 0 {
            if let Some(team) = &rule.team_id {
                team_links.entry((rule.org_id.clone(), team.clone())).or_default().insert(rule.group_name.clone());
            }
            continue;
        }
        let Some(rank_new) = rank(&rule.role) else { continue };
        let idp = rule.idp_decides != 0;
        let entry = orgs.entry(&rule.org_id).or_insert_with(|| OrgOutcome {
            org_id: rule.org_id.clone(),
            role: rule.role.clone(),
            group: Some(rule.group_name.clone()),
            teams: BTreeMap::new(),
            idp_decides: false,
            default: false,
            groups: BTreeSet::new(),
            team_groups: BTreeMap::new(),
        });
        if rank_new > rank(&entry.role).unwrap_or(0) {
            entry.role = rule.role.clone();
            entry.group = Some(rule.group_name.clone());
        }
        entry.idp_decides |= idp;
        entry.groups.insert(rule.group_name.clone());
        if let Some(team) = &rule.team_id {
            let managed = entry.teams.entry(team.clone()).or_insert(false);
            *managed |= idp;
            entry.team_groups.entry(team.clone()).or_default().insert(rule.group_name.clone());
        }
    }
    if orgs.is_empty() {
        if unmapped.refuse {
            return Outcome { refused: true, orgs: Vec::new(), team_links };
        }
        let orgs = unmapped
            .org_id
            .iter()
            .map(|org| OrgOutcome {
                org_id: org.clone(),
                role: unmapped.role.clone(),
                group: None,
                teams: BTreeMap::new(),
                idp_decides: false,
                default: true,
                groups: BTreeSet::new(),
                team_groups: BTreeMap::new(),
            })
            .collect();
        return Outcome { refused: false, orgs, team_links };
    }
    Outcome { refused: false, orgs: orgs.into_values().collect(), team_links }
}

/// The rules of `provider_id`.
pub async fn rules<'c, E>(db: E, provider_id: &str) -> ApiResult<Vec<Rule>>
where
    E: sqlx::Executor<'c, Database = sqlx::Any>,
{
    Ok(sqlx::query_as(
        "SELECT id, group_name, org_id, team_id, role, idp_decides, team_only FROM sso_group_mappings m \
         WHERE provider_id = $1 AND (team_only = 0 OR EXISTS (SELECT 1 FROM org_team_group_providers p \
         WHERE p.org_id = m.org_id AND p.provider_id = m.provider_id)) ORDER BY created_at, id",
    )
    .bind(provider_id)
    .fetch_all(db)
    .await?)
}

/// The rules of every provider that give a role in `org_id`: the group mapping SCIM groups of that
/// organization go through (docs/api/scim.md, "Groups and roles").
pub async fn org_rules<'c, E>(db: E, org_id: &str) -> ApiResult<Vec<Rule>>
where
    E: sqlx::Executor<'c, Database = sqlx::Any>,
{
    Ok(sqlx::query_as(
        "SELECT id, group_name, org_id, team_id, role, idp_decides, team_only FROM sso_group_mappings \
         WHERE org_id = $1 AND team_only = 0 ORDER BY created_at, id",
    )
    .bind(org_id)
    .fetch_all(db)
    .await?)
}

/// Whether an "IdP entscheidet" mapping (of a provider or of the organization's SCIM directory)
/// decides `user_id`'s role in `org_id`.
pub async fn is_managed(conn: &mut sqlx::AnyConnection, org_id: &str, user_id: &str) -> ApiResult<bool> {
    let row: Option<(i64,)> = sqlx::query_as(
        "SELECT 1 FROM sso_managed WHERE org_id = $1 AND user_id = $2 AND team_id = '' \
         UNION ALL SELECT 1 FROM scim_managed WHERE org_id = $3 AND user_id = $4 AND team_id = ''",
    )
    .bind(org_id)
    .bind(user_id)
    .bind(org_id)
    .bind(user_id)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(row.is_some())
}

/// Forgets that a group keeps `user_id`'s row in `team_id` (`sso_managed`, `scim_managed`): the
/// row was removed or added by hand, so a group leaving later does not take it away.
pub async fn release_team_row(
    conn: &mut sqlx::AnyConnection,
    user_id: &str,
    org_id: &str,
    team_id: &str,
) -> ApiResult<()> {
    for table in ["sso_managed", "scim_managed"] {
        // The table name comes from the list above, never from the request.
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "DELETE FROM {table} WHERE user_id = $1 AND org_id = $2 AND team_id = $3"
        )))
        .bind(user_id)
        .bind(org_id)
        .bind(team_id)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// Where the memberships an "IdP entscheidet" mapping gave are kept: per provider
/// (`sso_managed`), or per organization for its SCIM directory (`scim_managed`).
#[derive(Clone, Copy)]
enum Managed<'a> {
    Provider(&'a str),
    Scim(&'a str),
}

impl Managed<'_> {
    fn key(&self) -> &str {
        match self {
            Self::Provider(id) | Self::Scim(id) => id,
        }
    }

    fn select(&self) -> &'static str {
        match self {
            Self::Provider(_) => "SELECT org_id, team_id FROM sso_managed WHERE user_id = $1 AND provider_id = $2",
            Self::Scim(_) => "SELECT org_id, team_id FROM scim_managed WHERE user_id = $1 AND org_id = $2",
        }
    }

    fn clear(&self) -> &'static str {
        match self {
            Self::Provider(_) => "DELETE FROM sso_managed WHERE user_id = $1 AND provider_id = $2",
            Self::Scim(_) => "DELETE FROM scim_managed WHERE user_id = $1 AND org_id = $2",
        }
    }

    /// `$1` the user, `$2` the key, `$3` the organization, `$4` the team; `$5` and `$6` the
    /// organization and the user again.
    fn insert(&self) -> &'static str {
        match self {
            Self::Provider(_) => {
                "INSERT INTO sso_managed (user_id, provider_id, org_id, team_id) SELECT $1, $2, $3, $4 \
                 WHERE EXISTS (SELECT 1 FROM org_members WHERE org_id = $5 AND user_id = $6)"
            }
            Self::Scim(_) => {
                "INSERT INTO scim_managed (user_id, org_id, team_id) SELECT $1, $2, $4 \
                 WHERE $3 = $2 AND EXISTS (SELECT 1 FROM org_members WHERE org_id = $5 AND user_id = $6)"
            }
        }
    }
}

/// Whether SCIM of an organization may make a person a member there.
enum ScimJoin {
    /// The account this SCIM made and still owns (`scim_owned`).
    Owned,
    /// An account SCIM linked (in no other organization, or one that joined here by invitation):
    /// joined without the person's consent (`direct`).
    Linked,
    /// Never: `left` (the person left or was removed here) or `elsewhere` (a member of another
    /// organization, who joins only by invitation).
    Refused(&'static str),
}

async fn scim_join(conn: &mut sqlx::AnyConnection, org_id: &str, user_id: &str) -> ApiResult<ScimJoin> {
    let row: Option<(i64, Option<i64>)> =
        sqlx::query_as("SELECT created_account, left_at FROM scim_users WHERE org_id = $1 AND user_id = $2")
            .bind(org_id)
            .bind(user_id)
            .fetch_optional(&mut *conn)
            .await?;
    if row.as_ref().is_some_and(|(_, left)| left.is_some()) {
        return Ok(ScimJoin::Refused("left"));
    }
    let (elsewhere,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM org_members WHERE user_id = $1 AND org_id <> $2")
        .bind(user_id)
        .bind(org_id)
        .fetch_one(&mut *conn)
        .await?;
    if elsewhere > 0 {
        return Ok(ScimJoin::Refused("elsewhere"));
    }
    Ok(if row.is_some_and(|(created, _)| created != 0) { ScimJoin::Owned } else { ScimJoin::Linked })
}

/// Writes `outcome` for `user_id` after a sign-in through `provider_id`, inside the sign-in's
/// transaction. Answers the changes (for the audit entry) and the organizations whose rights
/// changed. Owners are never changed, so no organization loses its last owner. A join into an
/// organization whose members quota is full, or which is in the trash, is skipped (`quotas`: the
/// server's defaults, `crate::orgs::Defaults::load`).
pub async fn apply(
    conn: &mut sqlx::AnyConnection,
    provider_id: &str,
    user_id: &str,
    outcome: &Outcome,
    quotas: &crate::orgs::Defaults,
    now: i64,
) -> ApiResult<(Vec<Value>, BTreeSet<String>)> {
    apply_to(conn, Managed::Provider(provider_id), user_id, outcome, quotas, now).await
}

/// `apply` for the SCIM directory of `org_id`: `outcome` names only that organization, and what
/// "IdP entscheidet" gave is kept per organization (`scim_managed`).
pub async fn apply_scim(
    conn: &mut sqlx::AnyConnection,
    org_id: &str,
    user_id: &str,
    outcome: &Outcome,
    quotas: &crate::orgs::Defaults,
    now: i64,
) -> ApiResult<(Vec<Value>, BTreeSet<String>)> {
    debug_assert!(outcome.orgs.iter().all(|o| o.org_id == org_id), "SCIM maps into its own organization only");
    apply_to(conn, Managed::Scim(org_id), user_id, outcome, quotas, now).await
}

/// The group name that stands for a provider's default organization and role (the unmapped rule):
/// it leads in without a group, and a removal against it holds the same way (RG-27).
pub const DEFAULT_GROUP: &str = "";

/// The groups that lead into an organization (`team_id` empty) or a team, as one comparable key:
/// one `provider<TAB>group` line each, sorted, so that the part of each provider can be compared
/// on its own (a sign-in through one provider knows only that provider's groups).
pub fn group_key(groups: &BTreeSet<(String, String)>) -> String {
    groups.iter().map(|(provider, group)| format!("{provider}\t{group}")).collect::<Vec<_>>().join("\n")
}

/// Whether a key made for every provider's groups still holds when `provider_id` now leads in with
/// `groups`: the other providers' parts stay as recorded, this provider's part must be the same.
fn same_groups(key: &str, provider_id: &str, groups: &BTreeSet<String>) -> bool {
    let prefix = format!("{provider_id}\t");
    let mut now: BTreeSet<(String, String)> = key
        .split('\n')
        .filter(|line| !line.is_empty() && !line.starts_with(&prefix))
        .filter_map(|line| line.split_once('\t'))
        .map(|(p, g)| (p.to_string(), g.to_string()))
        .collect();
    now.extend(groups.iter().map(|g| (provider_id.to_string(), g.clone())));
    group_key(&now) == key
}

/// A decision against a group (`membership_holds`): `removed` or `lowered`.
#[derive(Clone, Debug, sqlx::FromRow)]
pub struct Hold {
    pub kind: String,
    pub group_key: String,
    pub group_role: String,
}

pub async fn hold(
    conn: &mut sqlx::AnyConnection,
    user_id: &str,
    org_id: &str,
    team_id: &str,
) -> ApiResult<Option<Hold>> {
    Ok(sqlx::query_as(
        "SELECT kind, group_key, group_role FROM membership_holds WHERE user_id = $1 AND org_id = $2 AND team_id = $3",
    )
    .bind(user_id)
    .bind(org_id)
    .bind(team_id)
    .fetch_optional(&mut *conn)
    .await?)
}

pub async fn clear_hold(conn: &mut sqlx::AnyConnection, user_id: &str, org_id: &str, team_id: &str) -> ApiResult<()> {
    sqlx::query("DELETE FROM membership_holds WHERE user_id = $1 AND org_id = $2 AND team_id = $3")
        .bind(user_id)
        .bind(org_id)
        .bind(team_id)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// The role given by hand before an "IdP entscheidet" group raised it (RG-28), if any.
/// A custom role deleted meanwhile comes back as the lowest role.
async fn hand_role(conn: &mut sqlx::AnyConnection, user_id: &str, org_id: &str) -> ApiResult<Option<String>> {
    let row: Option<(String,)> =
        sqlx::query_as("SELECT role FROM membership_hand_roles WHERE user_id = $1 AND org_id = $2")
            .bind(user_id)
            .bind(org_id)
            .fetch_optional(&mut *conn)
            .await?;
    let Some((role,)) = row else { return Ok(None) };
    if rank(&role).is_some() {
        return Ok(Some(role));
    }
    let custom: Option<(i64,)> = sqlx::query_as("SELECT 1 FROM roles WHERE org_id = $1 AND id = $2")
        .bind(org_id)
        .bind(&role)
        .fetch_optional(&mut *conn)
        .await?;
    Ok(Some(if custom.is_some() { role } else { "viewer".to_string() }))
}

async fn clear_hand_role(conn: &mut sqlx::AnyConnection, user_id: &str, org_id: &str) -> ApiResult<()> {
    sqlx::query("DELETE FROM membership_hand_roles WHERE user_id = $1 AND org_id = $2")
        .bind(user_id)
        .bind(org_id)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// The higher of two roles by rank; a custom role (no rank) counts as the role given by hand.
fn higher(hand: &str, group: &str) -> String {
    match (rank(hand), rank(group)) {
        (Some(h), Some(g)) if g > h => group.to_string(),
        _ => hand.to_string(),
    }
}

/// The groups that led `user_id` into `org_id` (or one of its teams) at the last sign-in through
/// each provider, as `(provider, group)`; [`DEFAULT_GROUP`] for a provider's default organization.
pub async fn groups_into(
    conn: &mut sqlx::AnyConnection,
    user_id: &str,
    org_id: &str,
    team_id: &str,
) -> ApiResult<BTreeSet<(String, String)>> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT provider_id, group_name FROM membership_groups WHERE user_id = $1 AND org_id = $2 AND team_id = $3",
    )
    .bind(user_id)
    .bind(org_id)
    .bind(team_id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows.into_iter().collect())
}

/// The highest role the mappings of the groups that lead `user_id` into `org_id` give now (the
/// server's default role for a provider's default organization), for "Die Gruppe gäbe ..." next
/// to a role lowered by hand. `None` when no group leads in.
pub async fn group_role(
    conn: &mut sqlx::AnyConnection,
    user_id: &str,
    org_id: &str,
    default_role: &str,
) -> ApiResult<Option<String>> {
    let roles: Vec<(String,)> = sqlx::query_as(
        "SELECT m.role FROM membership_groups g JOIN sso_group_mappings m ON m.provider_id = g.provider_id \
         AND m.group_name = g.group_name AND m.org_id = g.org_id AND m.team_only = 0 \
         WHERE g.user_id = $1 AND g.org_id = $2 AND g.team_id = ''",
    )
    .bind(user_id)
    .bind(org_id)
    .fetch_all(&mut *conn)
    .await?;
    let groups = groups_into(&mut *conn, user_id, org_id, "").await?;
    let by_default = groups.iter().any(|(_, g)| g == DEFAULT_GROUP);
    let mut best: Option<String> = None;
    for role in roles.into_iter().map(|(r,)| r).chain(by_default.then(|| default_role.to_string())) {
        best = Some(match best {
            Some(have) if rank(&have).unwrap_or(0) >= rank(&role).unwrap_or(0) => have,
            _ => role,
        });
    }
    Ok(best)
}

/// Records a decision against the groups that lead `user_id` into `org_id` or a team: a removal
/// or a leave (`removed`, which keeps the person out while the same groups lead in), or a lowered
/// role (`lowered`, which the groups do not raise again). Nothing when no group leads there
/// (docs/api/access.md, "Groups and manual changes"; D15).
#[allow(clippy::too_many_arguments)]
pub async fn record_hold(
    conn: &mut sqlx::AnyConnection,
    user_id: &str,
    org_id: &str,
    team_id: &str,
    kind: &str,
    role: &str,
    by: Option<&str>,
    now: i64,
) -> ApiResult<()> {
    let groups = groups_into(&mut *conn, user_id, org_id, team_id).await?;
    if groups.is_empty() {
        return Ok(());
    }
    clear_hold(&mut *conn, user_id, org_id, team_id).await?;
    sqlx::query(
        "INSERT INTO membership_holds (user_id, org_id, team_id, kind, group_key, group_role, by_user_id, created_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    )
    .bind(user_id)
    .bind(org_id)
    .bind(team_id)
    .bind(kind)
    .bind(group_key(&groups))
    .bind(role)
    .bind(by)
    .bind(now)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// The hold on `(org, team)` that still applies to `groups`; one made for other groups is gone
/// (the group membership changed, D15).
async fn live_hold(
    conn: &mut sqlx::AnyConnection,
    managed: Managed<'_>,
    user_id: &str,
    org_id: &str,
    team_id: &str,
    groups: Option<&BTreeSet<String>>,
) -> ApiResult<Option<Hold>> {
    // SCIM keeps its own record of who left (`scim_users.left_at`).
    let Managed::Provider(provider_id) = managed else { return Ok(None) };
    let Some(found) = hold(&mut *conn, user_id, org_id, team_id).await? else { return Ok(None) };
    let none = BTreeSet::new();
    if same_groups(&found.group_key, provider_id, groups.unwrap_or(&none)) {
        return Ok(Some(found));
    }
    clear_hold(&mut *conn, user_id, org_id, team_id).await?;
    Ok(None)
}

async fn apply_to(
    conn: &mut sqlx::AnyConnection,
    managed: Managed<'_>,
    user_id: &str,
    outcome: &Outcome,
    quotas: &crate::orgs::Defaults,
    now: i64,
) -> ApiResult<(Vec<Value>, BTreeSet<String>)> {
    let mut changes = Vec::new();
    let mut touched = BTreeSet::new();
    // A server admin's memberships are never changed or ended by a mapping, as SCIM leaves them
    // alone (`scim::provision::protection`): their reach into every organization comes from the
    // server-admin flag, and a membership they hold stays as an organization set it.
    let (server_admin,): (i64,) = sqlx::query_as("SELECT COALESCE(MAX(is_server_admin), 0) FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_one(&mut *conn)
        .await?;
    let server_admin = server_admin != 0;
    let before: Vec<(String, String)> =
        sqlx::query_as(managed.select()).bind(user_id).bind(managed.key()).fetch_all(&mut *conn).await?;
    let was = |org: &str, team: &str| before.iter().any(|(o, t)| o == org && t == team);
    let mut managed_now: BTreeSet<(String, String)> = BTreeSet::new();
    // The groups leading into each organization and team now, for the origin of memberships.
    let mut led: BTreeMap<(String, String), BTreeSet<String>> = BTreeMap::new();
    for org in &outcome.orgs {
        if !org.groups.is_empty() {
            led.insert((org.org_id.clone(), String::new()), org.groups.clone());
        } else if org.default {
            // The provider's default organization leads in without a group (RG-27).
            led.insert((org.org_id.clone(), String::new()), BTreeSet::from([DEFAULT_GROUP.to_string()]));
        }
        for (team, groups) in &org.team_groups {
            led.entry((org.org_id.clone(), team.clone())).or_default().extend(groups.iter().cloned());
        }
    }
    for ((org, team), groups) in &outcome.team_links {
        led.entry((org.clone(), team.clone())).or_default().extend(groups.iter().cloned());
    }
    for org in &outcome.orgs {
        // A role the provider decided before follows the groups now, also downwards.
        let was_managed = was(&org.org_id, "");
        crate::authz::lock_org(&mut *conn, &org.org_id).await?;
        // An organization in the trash keeps its memberships as they are until it is restored.
        let exists: Option<(i64,)> = sqlx::query_as("SELECT 1 FROM orgs WHERE id = $1 AND deleted_at IS NULL")
            .bind(&org.org_id)
            .fetch_optional(&mut *conn)
            .await?;
        if exists.is_none() {
            continue;
        }
        let org_key = (org.org_id.clone(), String::new());
        let held = live_hold(&mut *conn, managed, user_id, &org.org_id, "", led.get(&org_key)).await?;
        let current: Option<(String,)> =
            sqlx::query_as("SELECT role FROM org_members WHERE org_id = $1 AND user_id = $2")
                .bind(&org.org_id)
                .bind(user_id)
                .fetch_optional(&mut *conn)
                .await?;
        // Whether the mapping made this row or set its role, so "IdP entscheidet" may manage it;
        // a row that was there before stays as it was made (RG-28).
        let mut takes_over = was_managed;
        match current {
            None => {
                // Removed by hand (or left) while these groups led in: stays out until someone
                // admits the person again or the groups change (D15).
                if held.as_ref().is_some_and(|h| h.kind == "removed") {
                    changes.push(json!({ "orgId": org.org_id, "skipped": "removed" }));
                    continue;
                }
                // A full members quota keeps the person out, recorded with the other changes; the
                // next sign-in tries again (board Access084, frame 16).
                if !crate::orgs::has_room(quotas, &mut *conn, &org.org_id, crate::orgs::Quota::Members).await? {
                    changes.push(json!({ "orgId": org.org_id, "skipped": "quota_full" }));
                    continue;
                }
                let joined_by = match managed {
                    // A group mapping of a provider a server admin set up.
                    Managed::Provider(_) => "mapping",
                    Managed::Scim(scim_org) => match scim_join(&mut *conn, scim_org, user_id).await? {
                        ScimJoin::Owned => "scim_owned",
                        ScimJoin::Linked => "direct",
                        // The person left or was removed here, or belongs to another organization:
                        // SCIM never adds them (back); recorded with the other changes.
                        ScimJoin::Refused(reason) => {
                            changes.push(json!({ "orgId": org.org_id, "skipped": reason }));
                            continue;
                        }
                    },
                };
                sqlx::query(
                    "INSERT INTO org_members (org_id, user_id, role, created_at, joined_by) VALUES ($1, $2, $3, $4, $5)",
                )
                .bind(&org.org_id)
                .bind(user_id)
                .bind(&org.role)
                .bind(now)
                .bind(joined_by)
                .execute(&mut *conn)
                .await?;
                // In another organization now: no other organization's SCIM owns the account.
                crate::scim::release(&mut *conn, user_id, Some(&org.org_id)).await?;
                changes.push(json!({ "orgId": org.org_id, "added": org.role, "group": org.group }));
                touched.insert(org.org_id.clone());
                takes_over = true;
            }
            Some((role,))
                if role != "owner" && !server_admin && was_managed && !org.idp_decides && {
                    // An "IdP entscheidet" group that raised a role given by hand is gone, while
                    // another group still leads in: the role by hand applies again, raised only by
                    // what the remaining groups give (RG-28).
                    hand_role(&mut *conn, user_id, &org.org_id).await?.is_some()
                } =>
            {
                let hand = hand_role(&mut *conn, user_id, &org.org_id).await?.unwrap_or_default();
                let target = higher(&hand, &org.role);
                if target != role {
                    sqlx::query("UPDATE org_members SET role = $1 WHERE org_id = $2 AND user_id = $3")
                        .bind(&target)
                        .bind(&org.org_id)
                        .bind(user_id)
                        .execute(&mut *conn)
                        .await?;
                    changes.push(json!({ "orgId": org.org_id, "from": role, "to": target, "group": org.group }));
                    touched.insert(org.org_id.clone());
                }
                clear_hand_role(&mut *conn, user_id, &org.org_id).await?;
                takes_over = false;
            }
            Some((role,)) if role != "owner" && !server_admin => {
                let decided = org.idp_decides || was_managed;
                // A role lowered by hand stays while the same groups lead in (D15); "IdP
                // entscheidet" locks the role, so it is never lowered by hand.
                let lowered = !decided && held.as_ref().is_some_and(|h| h.kind == "lowered");
                let change = !lowered
                    && match rank(&role) {
                        Some(have) => have < rank(&org.role).unwrap_or(0) || (decided && role != org.role),
                        // A custom role: only "IdP entscheidet" replaces it.
                        None => decided,
                    };
                if change {
                    // Only a membership given by hand or by invitation; one a mapping made follows
                    // the provider as before.
                    let (joined_by,): (Option<String>,) =
                        sqlx::query_as("SELECT joined_by FROM org_members WHERE org_id = $1 AND user_id = $2")
                            .bind(&org.org_id)
                            .bind(user_id)
                            .fetch_one(&mut *conn)
                            .await?;
                    let by_hand = !matches!(joined_by.as_deref(), Some("mapping" | "scim_owned"));
                    if decided && !was_managed && by_hand {
                        // A row given by hand that "IdP entscheidet" now raises: its role by hand
                        // comes back when the group goes (RG-28, board Access084 frame 13).
                        sqlx::query(
                            "INSERT INTO membership_hand_roles (user_id, org_id, role) VALUES ($1, $2, $3) \
                             ON CONFLICT (user_id, org_id) DO NOTHING",
                        )
                        .bind(user_id)
                        .bind(&org.org_id)
                        .bind(&role)
                        .execute(&mut *conn)
                        .await?;
                    }
                    sqlx::query("UPDATE org_members SET role = $1 WHERE org_id = $2 AND user_id = $3")
                        .bind(&org.role)
                        .bind(&org.org_id)
                        .bind(user_id)
                        .execute(&mut *conn)
                        .await?;
                    changes.push(json!({ "orgId": org.org_id, "from": role, "to": org.role, "group": org.group }));
                    touched.insert(org.org_id.clone());
                    takes_over |= decided;
                }
            }
            Some(_) => {}
        }
        if org.idp_decides && !server_admin && takes_over {
            managed_now.insert(org_key);
        }
        for (team, idp) in &org.teams {
            let key = (org.org_id.clone(), team.clone());
            let row =
                team_row(&mut *conn, managed, user_id, &key, led.get(&key), now, &mut changes, &mut touched).await?;
            if row.is_some_and(|added| *idp && (added || was(&org.org_id, team))) {
                managed_now.insert(key);
            }
        }
    }
    // Team-only links (team sync): members of the organization join the team and leave it with the
    // group; members added by hand stay (RG-26, D7).
    for (key, groups) in &outcome.team_links {
        if managed_now.contains(key) {
            continue;
        }
        crate::authz::lock_org(&mut *conn, &key.0).await?;
        let member: Option<(i64,)> = sqlx::query_as("SELECT 1 FROM org_members WHERE org_id = $1 AND user_id = $2")
            .bind(&key.0)
            .bind(user_id)
            .fetch_optional(&mut *conn)
            .await?;
        if member.is_none() {
            continue;
        }
        let all = led.get(key).unwrap_or(groups);
        let row = team_row(&mut *conn, managed, user_id, key, Some(all), now, &mut changes, &mut touched).await?;
        if row.is_some_and(|added| added || was(&key.0, &key.1)) {
            managed_now.insert(key.clone());
        }
    }
    // What "IdP entscheidet" gave before and no group gives now ends; organizations first
    // collected, so a team row of a removed organization is not handled twice.
    let in_outcome: BTreeSet<&str> = outcome.orgs.iter().map(|o| o.org_id.as_str()).collect();
    for (org_id, team_id) in before.iter().filter(|key| !managed_now.contains(*key)) {
        if team_id.is_empty() {
            if in_outcome.contains(org_id.as_str()) {
                continue;
            }
            crate::authz::lock_org(&mut *conn, org_id).await?;
            let role: Option<(String,)> =
                sqlx::query_as("SELECT role FROM org_members WHERE org_id = $1 AND user_id = $2")
                    .bind(org_id)
                    .bind(user_id)
                    .fetch_optional(&mut *conn)
                    .await?;
            if role.as_ref().is_some_and(|(r,)| r != "owner") && !server_admin {
                if let Some(hand) = hand_role(&mut *conn, user_id, org_id).await? {
                    // The membership was given by hand before the group raised it: it stays,
                    // with the role given by hand (RG-28).
                    let from = role.map(|(r,)| r).unwrap_or_default();
                    sqlx::query("UPDATE org_members SET role = $1 WHERE org_id = $2 AND user_id = $3")
                        .bind(&hand)
                        .bind(org_id)
                        .bind(user_id)
                        .execute(&mut *conn)
                        .await?;
                    clear_hand_role(&mut *conn, user_id, org_id).await?;
                    changes.push(json!({ "orgId": org_id, "from": from, "to": hand }));
                } else {
                    crate::routes::members::remove_membership(&mut *conn, org_id, user_id).await?;
                    changes.push(json!({ "orgId": org_id, "removed": true }));
                }
                touched.insert(org_id.clone());
            }
        } else {
            let removed = sqlx::query("DELETE FROM team_members WHERE team_id = $1 AND user_id = $2")
                .bind(team_id)
                .bind(user_id)
                .execute(&mut *conn)
                .await?
                .rows_affected();
            if removed == 1 {
                changes.push(json!({ "orgId": org_id, "teamRemoved": team_id }));
                touched.insert(org_id.clone());
            }
        }
    }
    sqlx::query(managed.clear()).bind(user_id).bind(managed.key()).execute(&mut *conn).await?;
    for (org_id, team_id) in &managed_now {
        // A membership ended by hand meanwhile is not managed any more.
        sqlx::query(managed.insert())
            .bind(user_id)
            .bind(managed.key())
            .bind(org_id)
            .bind(team_id)
            .bind(org_id)
            .bind(user_id)
            .execute(&mut *conn)
            .await?;
    }
    if let Managed::Provider(provider_id) = managed {
        remember_groups(&mut *conn, provider_id, user_id, &led, now).await?;
    }
    Ok((changes, touched))
}

/// Adds `user_id` to the team `key.1` of the organization `key.0` unless a removal by hand keeps
/// them out. `None` when the team is not the organization's or the person stays out; else whether
/// the row is new.
#[allow(clippy::too_many_arguments)]
async fn team_row(
    conn: &mut sqlx::AnyConnection,
    managed: Managed<'_>,
    user_id: &str,
    key: &(String, String),
    groups: Option<&BTreeSet<String>>,
    now: i64,
    changes: &mut Vec<Value>,
    touched: &mut BTreeSet<String>,
) -> ApiResult<Option<bool>> {
    let (org_id, team) = key;
    let in_org: Option<(i64,)> = sqlx::query_as("SELECT 1 FROM teams WHERE id = $1 AND org_id = $2")
        .bind(team)
        .bind(org_id)
        .fetch_optional(&mut *conn)
        .await?;
    if in_org.is_none() {
        return Ok(None);
    }
    let held = live_hold(&mut *conn, managed, user_id, org_id, team, groups).await?;
    if held.is_some_and(|h| h.kind == "removed") {
        return Ok(None);
    }
    let added = sqlx::query(
        "INSERT INTO team_members (team_id, user_id, role, created_at, added_via) \
         VALUES ($1, $2, 'member', $3, 'group') ON CONFLICT (team_id, user_id) DO NOTHING",
    )
    .bind(team)
    .bind(user_id)
    .bind(now)
    .execute(&mut *conn)
    .await?
    .rows_affected()
        == 1;
    if added {
        changes.push(json!({ "orgId": org_id, "teamAdded": team }));
        touched.insert(org_id.clone());
    }
    Ok(Some(added))
}

/// Keeps the groups that led `user_id` where through `provider_id`, with the time each first did;
/// nothing for an organization or provider deleted meanwhile.
async fn remember_groups(
    conn: &mut sqlx::AnyConnection,
    provider_id: &str,
    user_id: &str,
    led: &BTreeMap<(String, String), BTreeSet<String>>,
    now: i64,
) -> ApiResult<()> {
    let known: Vec<(String, String, String, i64)> = sqlx::query_as(
        "SELECT org_id, team_id, group_name, since FROM membership_groups WHERE user_id = $1 AND provider_id = $2",
    )
    .bind(user_id)
    .bind(provider_id)
    .fetch_all(&mut *conn)
    .await?;
    sqlx::query("DELETE FROM membership_groups WHERE user_id = $1 AND provider_id = $2")
        .bind(user_id)
        .bind(provider_id)
        .execute(&mut *conn)
        .await?;
    for ((org_id, team_id), groups) in led {
        for group in groups {
            let since = known
                .iter()
                .find(|(o, t, g, _)| o == org_id && t == team_id && g == group)
                .map_or(now, |(_, _, _, since)| *since);
            sqlx::query(
                "INSERT INTO membership_groups (user_id, org_id, team_id, provider_id, group_name, since) \
                 SELECT $1, $2, $3, $4, $5, $6 WHERE EXISTS (SELECT 1 FROM orgs WHERE id = $7) \
                 AND EXISTS (SELECT 1 FROM sso_providers WHERE id = $8)",
            )
            .bind(user_id)
            .bind(org_id)
            .bind(team_id)
            .bind(provider_id)
            .bind(group)
            .bind(since)
            .bind(org_id)
            .bind(provider_id)
            .execute(&mut *conn)
            .await?;
        }
    }
    Ok(())
}

/// Writes the changes a sign-in or a directory sync made into the log of each organization they
/// touched, with their cause and group (RG-31); the server's own log keeps the whole entry.
#[allow(clippy::too_many_arguments)]
pub async fn record_in_orgs(
    conn: &mut sqlx::AnyConnection,
    actor: Option<&str>,
    address: Option<String>,
    user_id: &str,
    provider: &str,
    cause: &str,
    changes: &[Value],
    now: i64,
) -> ApiResult<()> {
    let orgs: BTreeSet<&str> = changes.iter().filter_map(|c| c["orgId"].as_str()).collect();
    for org_id in orgs {
        let here: Vec<&Value> = changes.iter().filter(|c| c["orgId"] == org_id).collect();
        let summary = json!({ "userId": user_id, "provider": provider, "cause": cause, "changes": here });
        let event = crate::audit::AuditEvent {
            org_id: Some(org_id),
            actor_user_id: actor,
            actor_address: address.clone(),
            action: "sso.memberships_changed",
            resource_type: Some("user"),
            resource_id: Some(user_id),
            summary,
            at_ms: now,
        };
        crate::audit::record(&mut *conn, &event).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(group: &str, org: &str, team: Option<&str>, role: &str, idp: bool) -> Rule {
        Rule {
            id: format!("{group}-{org}"),
            group_name: group.into(),
            org_id: org.into(),
            team_id: team.map(str::to_string),
            role: role.into(),
            idp_decides: i64::from(idp),
            team_only: 0,
        }
    }

    fn link(group: &str, org: &str, team: &str) -> Rule {
        Rule { team_only: 1, ..rule(group, org, Some(team), "", false) }
    }

    fn groups(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    const LET_IN: Unmapped = Unmapped { refuse: false, org_id: None, role: String::new() };

    #[test]
    fn the_highest_role_wins_and_teams_add_up() {
        let rules = [
            rule("alle", "o1", None, "viewer", false),
            rule("vertrieb", "o1", Some("t-vertrieb"), "editor", false),
            rule("admins", "o1", Some("t-plattform"), "admin", true),
            rule("nord", "o2", None, "editor", true),
        ];
        let out = resolve(&rules, &groups(&["alle", "vertrieb", "admins"]), &LET_IN);
        assert!(!out.refused);
        assert_eq!(out.orgs.len(), 1);
        let o1 = &out.orgs[0];
        assert_eq!((o1.role.as_str(), o1.group.as_deref()), ("admin", Some("admins")));
        assert!(o1.idp_decides);
        assert_eq!(o1.teams, BTreeMap::from([("t-plattform".into(), true), ("t-vertrieb".into(), false)]));
        // The order of rules does not matter.
        let mut reversed = rules.clone();
        reversed.reverse();
        assert_eq!(resolve(&reversed, &groups(&["alle", "vertrieb", "admins"]), &LET_IN).orgs[0].role, "admin");
        let out = resolve(&rules, &groups(&["alle"]), &LET_IN);
        assert_eq!(out.orgs[0].role, "viewer");
        assert!(!out.orgs[0].idp_decides);
    }

    #[test]
    fn groups_compare_exactly() {
        let rules = [rule("Admins", "o1", None, "admin", false)];
        assert!(resolve(&rules, &groups(&["admins"]), &LET_IN).orgs.is_empty());
    }

    #[test]
    fn people_without_a_group_get_the_default_or_are_refused() {
        let rules = [rule("x", "o1", None, "admin", false)];
        let default = Unmapped { refuse: false, org_id: Some("o9".into()), role: "viewer".into() };
        let out = resolve(&rules, &groups(&["y"]), &default);
        assert_eq!(out.orgs.len(), 1);
        assert!(out.orgs[0].default && out.orgs[0].group.is_none() && !out.orgs[0].idp_decides);
        assert_eq!((out.orgs[0].org_id.as_str(), out.orgs[0].role.as_str()), ("o9", "viewer"));
        assert_eq!(resolve(&rules, &groups(&[]), &LET_IN), Outcome::default());
        let refuse = Unmapped { refuse: true, org_id: Some("o9".into()), role: "viewer".into() };
        assert!(resolve(&rules, &groups(&["y"]), &refuse).refused);
        // A matching group is never refused, and the default is not added on top.
        let out = resolve(&rules, &groups(&["x"]), &refuse);
        assert!(!out.refused && out.orgs.len() == 1 && !out.orgs[0].default);
    }

    #[test]
    fn team_links_add_teams_but_never_a_membership() {
        let rules = [rule("alle", "o1", None, "viewer", false), link("plattform", "o1", "t1"), link("ops", "o2", "t2")];
        let out = resolve(&rules, &groups(&["alle", "plattform", "ops"]), &LET_IN);
        assert_eq!(out.orgs.len(), 1, "a team link makes nobody a member of o2");
        assert!(out.orgs[0].teams.is_empty());
        assert_eq!(out.orgs[0].groups, BTreeSet::from(["alle".to_string()]));
        assert_eq!(
            out.team_links,
            BTreeMap::from([
                (("o1".into(), "t1".into()), BTreeSet::from(["plattform".to_string()])),
                (("o2".into(), "t2".into()), BTreeSet::from(["ops".to_string()])),
            ])
        );
        // A team link alone is no matching group for the unmapped rule.
        let refuse = Unmapped { refuse: true, org_id: None, role: "viewer".into() };
        assert!(resolve(&[link("ops", "o2", "t2")], &groups(&["ops"]), &refuse).refused);
    }

    #[test]
    fn group_keys_compare_the_same_groups() {
        let pair = |p: &str, g: &str| (p.to_string(), g.to_string());
        let a = BTreeSet::from([pair("p2", "b"), pair("p1", "a"), pair("p1", "c")]);
        assert_eq!(group_key(&a), "p1\ta\np1\tc\np2\tb");
        assert_eq!(group_key(&BTreeSet::new()), "");
        // Each provider's part is compared on its own: the other provider's groups stay as
        // recorded while a sign-in through one provider knows only its own.
        let key = group_key(&a);
        let groups = |names: &[&str]| names.iter().map(|n| n.to_string()).collect::<BTreeSet<_>>();
        assert!(same_groups(&key, "p1", &groups(&["c", "a"])));
        assert!(same_groups(&key, "p2", &groups(&["b"])));
        assert!(!same_groups(&key, "p1", &groups(&["a"])));
        assert!(!same_groups(&key, "p2", &groups(&["b", "d"])));
        assert!(!same_groups(&key, "p3", &groups(&["x"])));
        // The default organization counts as a group of its own.
        let default = group_key(&BTreeSet::from([pair("p1", DEFAULT_GROUP)]));
        assert!(same_groups(&default, "p1", &groups(&[DEFAULT_GROUP])));
        assert!(!same_groups(&default, "p1", &groups(&["a"])));
    }

    #[test]
    fn roles_rank() {
        assert!(rank("viewer") < rank("editor") && rank("editor") < rank("admin") && rank("admin") < rank("owner"));
        assert_eq!(rank("0190-custom"), None);
    }
}
