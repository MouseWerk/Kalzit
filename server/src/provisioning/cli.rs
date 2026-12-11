//! `kalzit provision plan|apply|export` and `kalzit import grafana`: they read files on this
//! machine and talk to a running server's API with a service account's token
//! (`KALZIT_API_TOKEN`), the only way files reach a server. The values of the environment
//! variables data source files name are read here and sent with the request, over HTTPS (plain
//! HTTP only to this machine). Text output follows the system language (German or English);
//! `--output json` prints the API's answer, whose field names are English.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use reqwest::header::{AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderValue};
use reqwest::{Method, Url};
use serde_json::{Value, json};

use super::document::{self, DEFAULT_SET};
use super::engine::{Action, ApplyResult, Export, Plan, RequestFile, SetRequest};
use super::files;
use super::grafana::{ImportReport, ItemStatus};

/// The longest answer read from the server (an export of a large organization).
const MAX_ANSWER_BYTES: usize = 256 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(600);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lang {
    De,
    En,
}

/// German when the system speaks German, else English: `LC_ALL`, `LC_MESSAGES`, `LANG`, and on
/// Windows the user's interface language.
pub fn system_lang() -> Lang {
    for var in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(v) = std::env::var(var)
            && !v.is_empty()
        {
            return if v.to_ascii_lowercase().starts_with("de") { Lang::De } else { Lang::En };
        }
    }
    #[cfg(windows)]
    {
        // SAFETY: a plain query without arguments.
        let id = unsafe { windows::Win32::Globalization::GetUserDefaultUILanguage() };
        // The primary language is the low 10 bits; German is 0x07.
        if id & 0x3ff == 0x07 {
            return Lang::De;
        }
    }
    Lang::En
}

/// The texts of the command line, in both languages.
fn t(lang: Lang, key: &str) -> &'static str {
    let de = lang == Lang::De;
    match key {
        "create" => {
            if de {
                "anlegen"
            } else {
                "create"
            }
        }
        "update" => {
            if de {
                "ändern"
            } else {
                "update"
            }
        }
        "adopt" => {
            if de {
                "übernehmen"
            } else {
                "adopt"
            }
        }
        "delete" => {
            if de {
                "löschen"
            } else {
                "delete"
            }
        }
        "unchanged" => {
            if de {
                "unverändert"
            } else {
                "unchanged"
            }
        }
        "orphaned" => {
            if de {
                "verwaist"
            } else {
                "orphaned"
            }
        }
        "drifted" => {
            if de {
                "abgewichen"
            } else {
                "drifted"
            }
        }
        "summary" => {
            if de {
                "{create} anlegen, {update} ändern, {adopt} übernehmen, {delete} löschen, {unchanged} unverändert, \
                 {orphaned} verwaist, {drifted} abgewichen"
            } else {
                "{create} to create, {update} to update, {adopt} to adopt, {delete} to delete, {unchanged} unchanged, \
                 {orphaned} orphaned, {drifted} drifted"
            }
        }
        "orphans_hint" => {
            if de {
                "Verwaiste Ressourcen bleiben verwaltet und schreibgeschützt; --prune löscht sie."
            } else {
                "Orphaned resources stay managed and read-only; --prune deletes them."
            }
        }
        "applied" => {
            if de {
                "Angewendet."
            } else {
                "Applied."
            }
        }
        "nothing" => {
            if de {
                "Nichts zu tun."
            } else {
                "Nothing to do."
            }
        }
        "warning" => {
            if de {
                "Warnung"
            } else {
                "warning"
            }
        }
        "exported" => {
            if de {
                "{n} Dateien nach {dir} geschrieben."
            } else {
                "Wrote {n} files to {dir}."
            }
        }
        "skipped" => {
            if de {
                "ausgelassen"
            } else {
                "skipped"
            }
        }
        "converted" => {
            if de {
                "übernommen"
            } else {
                "converted"
            }
        }
        "approximated" => {
            if de {
                "angenähert"
            } else {
                "approximated"
            }
        }
        "import_summary" => {
            if de {
                "{converted} übernommen, {approximated} angenähert, {skipped} ausgelassen"
            } else {
                "{converted} converted, {approximated} approximated, {skipped} skipped"
            }
        }
        "imported" => {
            if de {
                "Dashboard angelegt: {id}"
            } else {
                "Dashboard created: {id}"
            }
        }
        "dry_run" => {
            if de {
                "Probelauf: nichts gespeichert."
            } else {
                "Dry run: nothing saved."
            }
        }
        "replaced" => {
            if de {
                "Neue Version von Dashboard {id} gespeichert."
            } else {
                "New version of dashboard {id} saved."
            }
        }
        "previous" => {
            if de {
                "Dieses Grafana-Dashboard ist schon als „{title}“ ({id}, Version {version}) importiert. Mit --replace {id} --replace-version {version} wird es ersetzt; ohne entsteht eine Kopie."
            } else {
                "This Grafana dashboard is already imported as \"{title}\" ({id}, version {version}). --replace {id} --replace-version {version} replaces it; without it a copy is made."
            }
        }
        "sources_header" => {
            if de {
                "Datenquelle in der Datei      Art            Verwendungen  Vorschlag in Kalzit"
            } else {
                "Data source in the file       Type           Uses          Suggested in Kalzit"
            }
        }
        "default_source" => {
            if de {
                "(Standard-Datenquelle)"
            } else {
                "(default data source)"
            }
        }
        "no_suggestion" => {
            if de {
                "keiner: mit --map {key}=NAME_ODER_ID wählen"
            } else {
                "none: pick one with --map {key}=NAME_OR_ID"
            }
        }
        "no_sources" => {
            if de {
                "Die Datei nennt keine Datenquelle."
            } else {
                "The file names no data source."
            }
        }
        "previous_copy_only" => {
            if de {
                "Dieses Grafana-Dashboard ist schon als „{title}“ ({id}) importiert. Ersetzen darfst du es nicht, deshalb entsteht eine Kopie."
            } else {
                "This Grafana dashboard is already imported as \"{title}\" ({id}). You may not replace it, so a copy is made."
            }
        }
        _ => "",
    }
}

fn fill(template: &str, values: &[(&str, String)]) -> String {
    let mut out = template.to_string();
    for (k, v) in values {
        out = out.replace(&format!("{{{k}}}"), v);
    }
    out
}

/// How to reach the server.
pub struct Connection {
    pub server: String,
    pub org: Option<String>,
    pub json: bool,
    /// Folders besides the set's folder that secret files may come from (`--secret-dir`).
    pub secret_dirs: Vec<PathBuf>,
}

struct Client {
    http: crate::http::HttpClient,
    base: Url,
    token: String,
}

fn client(server: &str) -> Result<Client> {
    client_with(server, std::env::var("KALZIT_API_TOKEN").unwrap_or_default())
}

fn client_with(server: &str, token: String) -> Result<Client> {
    if token.trim().is_empty() {
        bail!("set KALZIT_API_TOKEN to a token of a service account of the organization (docs/guide/provisioning.md)");
    }
    let mut base = Url::parse(server.trim()).with_context(|| format!("--server {server} is not a URL"))?;
    if !base.path().ends_with('/') {
        let path = format!("{}/", base.path());
        base.set_path(&path);
    }
    let local = matches!(base.host_str(), Some("localhost" | "127.0.0.1" | "[::1]" | "::1"));
    match base.scheme() {
        "https" => {}
        "http" if local => {}
        _ => bail!(
            "--server must be https:// (plain http only to this machine), since the token and secrets travel with it"
        ),
    }
    // The target rules of data sources do not apply here; only metadata addresses stay refused.
    let policy = crate::datasources::targets::TargetPolicy::new(&std::env::temp_dir(), "", &[], &[]);
    let http = crate::http::client(crate::http::HttpOptions {
        timeout: TIMEOUT,
        extra_root_pem: None,
        skip_tls_verify: false,
        policy: Arc::new(policy),
    })
    .map_err(|e| anyhow::anyhow!("{e}"))?;
    Ok(Client { http, base, token })
}

/// An organization's id as the server writes it: a canonical UUID (lowercase, hyphenated).
pub fn check_org_id(id: &str) -> Result<()> {
    let canonical = uuid::Uuid::parse_str(id).map(|u| u.hyphenated().to_string()).ok();
    if canonical.as_deref() != Some(id) {
        bail!("{id:?} is not an organization id (a UUID such as 0199a0b1-...; see Administration, Organization)");
    }
    Ok(())
}

impl Client {
    /// The URL of `segments` below `api/orgs/{org}`, each segment escaped on its own, so nothing
    /// in them can change the path, add a query or a fragment.
    fn url(&self, org: &str, segments: &[&str], query: Option<(&str, &str)>) -> Result<Url> {
        check_org_id(org)?;
        let mut url = self.base.clone();
        url.path_segments_mut()
            .map_err(|()| anyhow::anyhow!("--server cannot carry a path"))?
            .pop_if_empty()
            .extend(["api", "orgs", org])
            .extend(segments);
        if let Some((k, v)) = query {
            url.query_pairs_mut().append_pair(k, v);
        }
        Ok(url)
    }

    /// One request to exactly `url`. Redirects are not followed: the token and secrets go only
    /// where `--server` points, and a redirect is an error naming where it led.
    async fn call(&self, method: Method, url: Url, body: Option<&Value>) -> Result<Value> {
        let mut headers = HeaderMap::new();
        let mut auth = HeaderValue::from_str(&format!("Bearer {}", self.token.trim()))
            .context("the token has invalid characters")?;
        auth.set_sensitive(true);
        headers.insert(AUTHORIZATION, auth);
        let bytes = match body {
            Some(b) => {
                headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
                Some(serde_json::to_vec(b)?)
            }
            None => None,
        };
        let response = self.http.send_once(method, url, headers, bytes).await.map_err(|e| anyhow::anyhow!("{e}"))?;
        let status = response.status();
        if status.is_redirection() {
            let to = response.headers().get(reqwest::header::LOCATION).and_then(|l| l.to_str().ok()).unwrap_or("");
            bail!("the server answered {status} with a redirect to {to:?}; give --server the address it serves under");
        }
        let raw = crate::http::read_limited(response, MAX_ANSWER_BYTES).await.map_err(|e| anyhow::anyhow!("{e}"))?;
        let value: Value = serde_json::from_slice(&raw).unwrap_or(Value::Null);
        if !status.is_success() {
            let message = value["error"]["message"].as_str().map(String::from).unwrap_or_else(|| status.to_string());
            let code = value["error"]["code"].as_str().unwrap_or("error");
            bail!("{code}: {message}");
        }
        Ok(value)
    }
}

/// The organization and set of a folder: the flags, else the folder's `org.yaml`.
fn org_and_set(conn: &Connection, folder: &files::SetFolder, set: Option<&str>) -> Result<(String, String)> {
    let org = conn
        .org
        .clone()
        .or_else(|| folder.org.as_ref().and_then(|o| o.id.clone()))
        .context("name the organization with --org or an org.yaml with its id")?;
    if let Some(file) = folder.org.as_ref().and_then(|o| o.id.as_deref()) {
        check_org_id(file).context("the id in org.yaml")?;
        if conn.org.as_deref().is_some_and(|flag| flag != file) {
            bail!("--org {org} differs from the organization {file} in org.yaml");
        }
    }
    check_org_id(&org)?;
    let set = set
        .map(String::from)
        .or_else(|| folder.org.as_ref().and_then(|o| o.set.clone()))
        .unwrap_or_else(|| DEFAULT_SET.to_string());
    document::check_set(&set).map_err(|e| anyhow::anyhow!(e))?;
    Ok((org, set))
}

fn request(dir: &Path, conn: &Connection, set: Option<&str>, prune: bool) -> Result<(String, SetRequest)> {
    let folder = files::read_folder(dir)?;
    let (org, set) = org_and_set(conn, &folder, set)?;
    let resource_files: Vec<document::SourceFile> =
        folder.files.into_iter().filter(|f| !document::is_org_file(&f.path)).collect();
    // The files are checked here first, so a problem is reported without a round trip; the
    // server checks them again.
    let paths: Vec<&str> = resource_files.iter().map(|f| f.path.as_str()).collect();
    let problems = document::check_paths(&paths);
    if !problems.is_empty() {
        bail!(problems.iter().map(ToString::to_string).collect::<Vec<_>>().join("\n"));
    }
    let docs = document::parse_all(&resource_files)
        .map_err(|problems| anyhow::anyhow!(problems.iter().map(ToString::to_string).collect::<Vec<_>>().join("\n")))?;
    // Every reference is checked before anything is read: no variable of Kalzit's own, no file
    // of Kalzit's own or on another machine.
    let refs = document::referenced_secrets(&docs)
        .map_err(|problems| anyhow::anyhow!(problems.iter().map(ToString::to_string).collect::<Vec<_>>().join("\n")))?;
    let mut secret_values = BTreeMap::new();
    // Resolved at the first secret file only, so a wrong --secret-dir does not stop a set without
    // secret files; with one, it is an error before anything is read.
    let mut roots: Option<SecretRoots> = None;
    for r in refs {
        let source = r.check().map_err(|e| anyhow::anyhow!(e))?;
        let Some(key) = source.key() else { continue };
        match source {
            document::SecretSource::Env(name) => {
                if let Ok(value) = std::env::var(name) {
                    secret_values.insert(key, value);
                }
            }
            document::SecretSource::File(path) => {
                let roots = match &mut roots {
                    Some(roots) => roots,
                    empty => empty.insert(SecretRoots::new(dir, &conn.secret_dirs)?),
                };
                secret_values.insert(key, read_secret_file(roots, path)?);
            }
            document::SecretSource::Store => {}
        }
    }
    refuse_own_values(&secret_values, std::env::vars_os())?;
    let files = resource_files
        .into_iter()
        .map(|f| {
            let content = String::from_utf8(f.bytes).map_err(|_| anyhow::anyhow!("{} is not UTF-8 text", f.path))?;
            Ok(RequestFile { path: f.path, content })
        })
        .collect::<Result<Vec<_>>>()?;
    Ok((org, SetRequest { set: Some(set), files, prune, secret_values }))
}

/// The folders secret files may come from: the set's folder, and the folders given with
/// `--secret-dir` (or `KALZIT_PROVISION_SECRET_DIRS`), each resolved once at the start.
pub struct SecretRoots {
    roots: Vec<PathBuf>,
}

impl SecretRoots {
    pub fn new(set_dir: &Path, secret_dirs: &[PathBuf]) -> Result<Self> {
        let mut roots = vec![std::fs::canonicalize(set_dir).with_context(|| format!("reading {}", set_dir.display()))?];
        for dir in secret_dirs {
            let root = std::fs::canonicalize(dir)
                .with_context(|| format!("the secret folder {} (--secret-dir) cannot be read", dir.display()))?;
            if !root.is_dir() {
                bail!("the secret folder {} (--secret-dir) is not a folder", dir.display());
            }
            if is_system_path(&root) || has_own_part(&root) {
                bail!(
                    "the secret folder {} (--secret-dir) is a system path or one of Kalzit's own folders",
                    dir.display()
                );
            }
            roots.push(root);
        }
        Ok(Self { roots })
    }

    /// The part of `full` (a resolved path) below the first root it lies in.
    fn relative<'a>(&self, full: &'a Path) -> Option<Vec<std::path::Component<'a>>> {
        self.roots.iter().find_map(|root| below(full, root))
    }
}

/// The components of `path` below `root`, compared part by part (case-insensitive on Windows,
/// whose file names are); `None` when `path` is not inside `root`.
fn below<'a>(path: &'a Path, root: &Path) -> Option<Vec<std::path::Component<'a>>> {
    let mut parts = path.components();
    for want in root.components() {
        let got = parts.next()?;
        let same = if cfg!(windows) {
            got.as_os_str().to_string_lossy().to_lowercase() == want.as_os_str().to_string_lossy().to_lowercase()
        } else {
            got == want
        };
        if !same {
            return None;
        }
    }
    Some(parts.collect())
}

/// A path part named like Kalzit: its data folder, its configuration and its keys.
fn has_own_part(path: &Path) -> bool {
    path.components().any(|c| c.as_os_str().to_string_lossy().to_ascii_lowercase().contains("kalzit"))
}

/// A secret from a file inside the set's folder or a folder given with `--secret-dir`. One line
/// break at the end (as editors write it) is dropped. A relative path is relative to the set's
/// folder.
///
/// The file is opened first and then checked by its handle, so a link or folder swapped in
/// between cannot point the read elsewhere: where the handle really points (links resolved) must
/// lie inside one of those folders, it must be a regular file with exactly one name (no hard
/// link into another place), and at most `MAX_SECRET_FILE_BYTES` of it are read, whatever size
/// the system reports (files under `/proc` report none).
fn read_secret_file(roots: &SecretRoots, path: &str) -> Result<String> {
    use std::io::Read;

    document::check_secret_file(path).map_err(|e| anyhow::anyhow!(e))?;
    let named = Path::new(path.trim());
    let joined = if named.is_absolute() { named.to_path_buf() } else { roots.roots[0].join(named) };
    let context = || format!("reading the secret file {path}");
    // A plain error for a folder or a pipe before anything is opened; the handle is checked again.
    if !std::fs::metadata(&joined).with_context(context)?.is_file() {
        bail!("the secret file {path} is not a regular file");
    }
    let file = open_secret(&joined).with_context(context)?;
    let meta = file.metadata().with_context(context)?;
    if !meta.is_file() {
        bail!("the secret file {path} is not a regular file");
    }
    if link_count(&file, &meta).with_context(context)? != 1 {
        bail!("the secret file {path} has more than one name (a hard link); secret files have one name");
    }
    let full = opened_path(&file, &joined).with_context(context)?;
    let Some(inside) = roots.relative(&full) else {
        bail!(
            "the secret file {path} is outside the set's folder and the folders given with --secret-dir (links \
             included); secret files stay in those folders"
        );
    };
    // The same rule as for the written path, on where the file really is below its folder.
    if inside.iter().any(|c| c.as_os_str().to_string_lossy().to_ascii_lowercase().contains("kalzit")) {
        bail!("the secret file {path} is one of Kalzit's own files or folders; secrets come from other files");
    }
    if is_system_path(&full) {
        bail!("the secret file {path} leads to a system or device path; secret files are regular files");
    }
    let mut bytes = Vec::new();
    file.take(document::MAX_SECRET_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .with_context(|| format!("reading the secret file {path}"))?;
    if bytes.len() as u64 > document::MAX_SECRET_FILE_BYTES {
        bail!("the secret file {path} is larger than {} bytes", document::MAX_SECRET_FILE_BYTES);
    }
    let text = String::from_utf8(bytes).map_err(|_| anyhow::anyhow!("the secret file {path} is not UTF-8 text"))?;
    let text = text.strip_suffix('\n').map(|t| t.strip_suffix('\r').unwrap_or(t)).unwrap_or(&text);
    Ok(text.to_string())
}

/// Opens a secret file for reading. On Unix without blocking, so a pipe swapped in after the
/// first look cannot hang the command line (the handle must then be a regular file anyway).
fn open_secret(path: &Path) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK);
    }
    options.open(path)
}

/// How many names (hard links) the opened file has.
#[cfg(unix)]
fn link_count(_file: &std::fs::File, meta: &std::fs::Metadata) -> std::io::Result<u64> {
    use std::os::unix::fs::MetadataExt;
    Ok(meta.nlink())
}

/// How many names (hard links) the opened file has.
#[cfg(windows)]
fn link_count(file: &std::fs::File, _meta: &std::fs::Metadata) -> std::io::Result<u64> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle};
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the handle belongs to `file`, which outlives the call; `info` is a valid out
    // pointer for its duration.
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }.map_err(std::io::Error::other)?;
    Ok(u64::from(info.nNumberOfLinks))
}

/// Where an opened file really is, with every link resolved: from the handle itself
/// (`/proc/self/fd` on Linux, the final path of the handle on Windows). Elsewhere, or without
/// `/proc`, the path is resolved again and must name the very file the handle has open.
fn opened_path(file: &std::fs::File, opened: &Path) -> Result<PathBuf> {
    #[cfg(target_os = "linux")]
    {
        use std::os::fd::AsRawFd;
        if let Ok(path) = std::fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd())) {
            return Ok(path);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStringExt;
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::Foundation::HANDLE;
        use windows::Win32::Storage::FileSystem::{FILE_NAME_NORMALIZED, GetFinalPathNameByHandleW};
        let _ = opened;
        let handle = HANDLE(file.as_raw_handle());
        let mut buf = vec![0u16; 512];
        loop {
            // SAFETY: the handle belongs to `file`, which outlives the call; `buf` is a valid,
            // writable buffer of its length.
            let n = unsafe { GetFinalPathNameByHandleW(handle, &mut buf, FILE_NAME_NORMALIZED) } as usize;
            if n == 0 {
                return Err(std::io::Error::last_os_error().into());
            }
            if n < buf.len() {
                buf.truncate(n);
                return Ok(PathBuf::from(std::ffi::OsString::from_wide(&buf)));
            }
            buf.resize(n + 1, 0);
        }
    }
    #[cfg(not(windows))]
    {
        use std::os::unix::fs::MetadataExt;
        let full = std::fs::canonicalize(opened)?;
        let (now, open) = (std::fs::metadata(&full)?, file.metadata()?);
        if (now.dev(), now.ino()) != (open.dev(), open.ino()) {
            bail!("the file changed while it was read");
        }
        Ok(full)
    }
}

/// Paths that are views of the system rather than files: `/proc`, `/sys` and `/dev` on Linux,
/// device namespaces (`\\.\`, `\\?\GLOBALROOT`) on Windows.
fn is_system_path(path: &Path) -> bool {
    if cfg!(windows) {
        let text = path.to_string_lossy().to_ascii_lowercase();
        return text.starts_with(r"\\.\") || text.starts_with(r"\\?\globalroot") || text.starts_with("//./");
    }
    ["/proc", "/sys", "/dev"].iter().any(|system| path.starts_with(system))
}

/// Values of Kalzit's own variables (`KALZIT_*`: the API token, the secrets key, the database
/// address) never leave with a secret, whichever variable or file it was read from. Values
/// shorter than 8 characters (a language, a port) are too common to tell apart and are not
/// looked for.
fn refuse_own_values(
    secrets: &BTreeMap<String, String>,
    env: impl IntoIterator<Item = (std::ffi::OsString, std::ffi::OsString)>,
) -> Result<()> {
    let own: Vec<(String, String)> = env
        .into_iter()
        .filter_map(|(name, value)| Some((name.into_string().ok()?, value.into_string().ok()?)))
        .filter(|(name, value)| name.to_ascii_uppercase().starts_with("KALZIT_") && value.trim().len() >= 8)
        .collect();
    for (key, secret) in secrets {
        if let Some((name, _)) = own.iter().find(|(_, value)| secret.contains(value.trim())) {
            let source = key.strip_prefix("file:").map_or_else(|| key.clone(), |p| format!("the file {p}"));
            bail!("the secret from {source} holds the value of {name}, one of Kalzit's own variables; it is not sent");
        }
    }
    Ok(())
}

fn action_text(lang: Lang, action: Action) -> &'static str {
    t(lang, action.as_str())
}

/// A plan as text.
pub fn plan_text(lang: Lang, plan: &Plan) -> String {
    let mut out = String::new();
    for c in &plan.changes {
        let mut line =
            format!("{:<12} {:<11} {:<30} {}", action_text(lang, c.action), c.kind.document_kind(), c.uid, c.name);
        if c.drifted {
            line.push_str(&format!(" [{}]", t(lang, "drifted")));
        }
        if !c.fields.is_empty() {
            line.push_str(&format!(" ({})", c.fields.join(", ")));
        }
        out.push_str(line.trim_end());
        out.push('\n');
    }
    let n = &plan.counts;
    out.push_str(&fill(
        t(lang, "summary"),
        &[
            ("create", n.create.to_string()),
            ("update", n.update.to_string()),
            ("adopt", n.adopt.to_string()),
            ("delete", n.delete.to_string()),
            ("unchanged", n.unchanged.to_string()),
            ("orphaned", n.orphaned.to_string()),
            ("drifted", n.drifted.to_string()),
        ],
    ));
    if n.orphaned > 0 {
        out.push('\n');
        out.push_str(t(lang, "orphans_hint"));
    }
    out
}

fn pretty(value: &Value) -> String {
    serde_json::to_string_pretty(value).unwrap_or_default()
}

/// A plan's text (or JSON) and whether it would change anything (for `--exit-code`).
pub async fn plan(dir: &Path, conn: &Connection, set: Option<&str>, prune: bool) -> Result<(String, bool)> {
    let lang = system_lang();
    let (org, body) = request(dir, conn, set, prune)?;
    let client = client(&conn.server)?;
    let url = client.url(&org, &["provisioning", "plan"], None)?;
    let answer = client.call(Method::POST, url, Some(&json!(body))).await?;
    let plan: Plan = serde_json::from_value(answer.clone()).context("reading the server's answer")?;
    let changes = plan.changes.iter().any(|c| !matches!(c.action, Action::Unchanged | Action::Orphaned));
    if conn.json {
        return Ok((pretty(&answer), changes));
    }
    Ok((plan_text(lang, &plan), changes))
}

pub async fn apply(dir: &Path, conn: &Connection, set: Option<&str>, prune: bool) -> Result<String> {
    let lang = system_lang();
    let (org, body) = request(dir, conn, set, prune)?;
    let client = client(&conn.server)?;
    let url = client.url(&org, &["provisioning", "apply"], None)?;
    let answer = client.call(Method::POST, url, Some(&json!(body))).await?;
    if conn.json {
        return Ok(pretty(&answer));
    }
    let result: ApplyResult = serde_json::from_value(answer).context("reading the server's answer")?;
    let mut out = plan_text(lang, &result.plan);
    out.push('\n');
    let changed = result.plan.changes.iter().any(|c| !matches!(c.action, Action::Unchanged | Action::Orphaned));
    out.push_str(t(lang, if changed { "applied" } else { "nothing" }));
    for w in &result.warnings {
        out.push_str(&format!("\n{}: {} {}: {}", t(lang, "warning"), w.kind.document_kind(), w.uid, w.message));
    }
    Ok(out)
}

pub async fn export(dir: &Path, conn: &Connection, set: Option<&str>) -> Result<String> {
    let lang = system_lang();
    let org = conn.org.clone().context("name the organization with --org")?;
    check_org_id(&org)?;
    let set = set.unwrap_or(DEFAULT_SET);
    document::check_set(set).map_err(|e| anyhow::anyhow!(e))?;
    let client = client(&conn.server)?;
    let url = client.url(&org, &["provisioning", "export"], Some(("set", set)))?;
    let answer = client.call(Method::GET, url, None).await?;
    let export: Export = serde_json::from_value(answer.clone()).context("reading the server's answer")?;
    // Every path is checked before the first file is written, so an export is never half done
    // because of a path.
    let paths: Vec<&str> = export.files.iter().map(|f| f.path.as_str()).collect();
    let problems = document::check_paths(&paths);
    if !problems.is_empty() {
        bail!(
            "the server sent paths that are not written: {}",
            problems.iter().map(ToString::to_string).collect::<Vec<_>>().join("; ")
        );
    }
    std::fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
    for f in &export.files {
        files::check_target(dir, &f.path)?;
    }
    for f in &export.files {
        files::write_file(dir, &f.path, &f.content)?;
    }
    if conn.json {
        let skipped = serde_json::to_value(&export.skipped).unwrap_or_default();
        let paths: Vec<&str> = export.files.iter().map(|f| f.path.as_str()).collect();
        return Ok(pretty(&json!({ "set": export.set, "files": paths, "skipped": skipped })));
    }
    let mut out =
        fill(t(lang, "exported"), &[("n", export.files.len().to_string()), ("dir", dir.display().to_string())]);
    for s in &export.skipped {
        out.push_str(&format!(
            "\n{:<12} {:<11} {} ({}): {}",
            t(lang, "skipped"),
            s.kind.document_kind(),
            s.resource_id,
            s.name,
            s.reason
        ));
    }
    Ok(out)
}

/// An import report as text.
pub fn report_text(lang: Lang, report: &ImportReport) -> String {
    let mut out = String::new();
    for item in &report.items {
        let status = match item.status {
            ItemStatus::Converted => t(lang, "converted"),
            ItemStatus::Approximated => t(lang, "approximated"),
            ItemStatus::Skipped => t(lang, "skipped"),
        };
        out.push_str(&format!("{status:<13} {}", item.name));
        for note in &item.notes {
            out.push_str(&format!("\n{:<13}   {}", "", note.text));
        }
        out.push('\n');
    }
    out.push_str(&fill(
        t(lang, "import_summary"),
        &[
            ("converted", report.counts.converted.to_string()),
            ("approximated", report.counts.approximated.to_string()),
            ("skipped", report.counts.skipped.to_string()),
        ],
    ));
    out
}

/// `--map GRAFANA=KALZIT`: a Grafana data source (uid, name, `${DS_X}` input or `default`) to a
/// Kalzit data source, by its id or its name ([`resolve_mapping`]).
pub fn parse_mapping(raw: &[String], lang: Lang) -> Result<BTreeMap<String, String>> {
    let mut out = BTreeMap::new();
    for m in raw {
        let wrong = || match lang {
            Lang::De => format!("--map {m}: erwartet GRAFANA=KALZIT_DATENQUELLE"),
            Lang::En => format!("--map {m}: expected GRAFANA=KALZIT_DATA_SOURCE"),
        };
        let (from, to) = m.rsplit_once('=').with_context(wrong)?;
        if from.trim().is_empty() || to.trim().is_empty() {
            bail!(wrong());
        }
        out.insert(from.trim().to_string(), to.trim().to_string());
    }
    Ok(out)
}

/// `--input NAME=VALUE`: the value of a constant an export for another instance asks for
/// (`__inputs` of type `constant`), as Grafana asks on its import.
pub fn parse_inputs(raw: &[String], lang: Lang) -> Result<BTreeMap<String, String>> {
    let mut out = BTreeMap::new();
    for i in raw {
        let wrong = || match lang {
            Lang::De => format!("--input {i}: erwartet NAME=WERT"),
            Lang::En => format!("--input {i}: expected NAME=VALUE"),
        };
        let (name, value) = i.split_once('=').with_context(wrong)?;
        if name.trim().is_empty() {
            bail!(wrong());
        }
        out.insert(name.trim().to_string(), value.to_string());
    }
    Ok(out)
}

/// A Kalzit data source as the list answers it.
#[derive(Clone, Debug, PartialEq)]
pub struct OrgSource {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub is_default: bool,
    /// Whether the caller may query it.
    pub query: bool,
}

/// The data sources of the organization the caller can open or query, every page of the list.
async fn org_sources(client: &Client, org: &str) -> Result<Vec<OrgSource>> {
    let mut out = Vec::new();
    let mut cursor: Option<String> = None;
    // 200 per page; 50 pages is far beyond any organization.
    for _ in 0..50 {
        let mut url = client.url(org, &["datasources"], Some(("limit", "200")))?;
        if let Some(c) = &cursor {
            url.query_pairs_mut().append_pair("cursor", c);
        }
        let page = client.call(Method::GET, url, None).await?;
        for item in page["items"].as_array().into_iter().flatten() {
            let (Some(id), Some(name), Some(kind)) =
                (item["id"].as_str(), item["name"].as_str(), item["kind"].as_str())
            else {
                continue;
            };
            if !item["deletedAt"].is_null() {
                continue;
            }
            out.push(OrgSource {
                id: id.to_string(),
                name: name.to_string(),
                kind: kind.to_string(),
                is_default: item["isDefault"] == json!(true),
                query: item["access"]["query"] == json!(true),
            });
        }
        match page["nextCursor"].as_str() {
            Some(next) => cursor = Some(next.to_string()),
            None => break,
        }
    }
    Ok(out)
}

/// The mapping with each Kalzit side as an id (GI-34): an id stays, a name (any case) becomes the
/// id of the one source of that name; a name several sources share must be given as an id. What
/// is neither goes to the server as it is, which names it in its answer.
pub fn resolve_mapping(
    mapping: &BTreeMap<String, String>,
    sources: &[OrgSource],
    lang: Lang,
) -> Result<BTreeMap<String, String>> {
    let mut out = BTreeMap::new();
    for (grafana, kalzit) in mapping {
        let id = if sources.iter().any(|s| s.id == *kalzit) {
            kalzit.clone()
        } else {
            let named: Vec<&OrgSource> =
                sources.iter().filter(|s| s.name.trim().eq_ignore_ascii_case(kalzit.trim())).collect();
            match named.as_slice() {
                [one] => one.id.clone(),
                [] => kalzit.clone(),
                several => {
                    let (n, ids) =
                        (several.len(), several.iter().map(|s| s.id.as_str()).collect::<Vec<_>>().join(", "));
                    match lang {
                        Lang::De => {
                            bail!("--map {grafana}={kalzit}: {n} Datenquellen heißen so ({ids}); gib die ID an")
                        }
                        Lang::En => {
                            bail!("--map {grafana}={kalzit}: {n} data sources have that name ({ids}); give the id")
                        }
                    }
                }
            }
        };
        out.insert(grafana.clone(), id);
    }
    Ok(out)
}

/// The Kalzit source proposed for one of the file, as the import page proposes it: for Grafana's
/// default the organization's default (when the caller may query it), else the one of the same
/// name and kind, else the only one of its kind.
fn suggest<'a>(source: &super::grafana::FileSource, sources: &'a [OrgSource]) -> Option<&'a OrgSource> {
    if source.key == "default" {
        return sources.iter().find(|s| s.is_default && s.query);
    }
    let fits = |s: &&OrgSource| source.kind.as_deref().is_none_or(|k| k == s.kind);
    let named: Vec<&OrgSource> = sources
        .iter()
        .filter(|s| !source.label.is_empty() && s.name.trim().eq_ignore_ascii_case(source.label.trim()))
        .filter(fits)
        .collect();
    if let [one] = named.as_slice() {
        return Some(one);
    }
    let kind = source.kind.as_deref()?;
    let of_kind: Vec<&OrgSource> = sources.iter().filter(|s| s.kind == kind).collect();
    if let [one] = of_kind.as_slice() { Some(one) } else { None }
}

/// `--list-sources`: each data source the file names, its uses and the Kalzit source proposed.
pub fn sources_text(lang: Lang, file: &[super::grafana::FileSource], sources: &[OrgSource]) -> String {
    if file.is_empty() {
        return t(lang, "no_sources").to_string();
    }
    let mut out = t(lang, "sources_header").to_string();
    for s in file {
        let shown = if s.key == "default" { t(lang, "default_source").to_string() } else { s.key.clone() };
        let suggestion = match suggest(s, sources) {
            Some(k) => format!("{} ({}): --map {}={}", k.name, k.id, s.key, k.id),
            None => fill(t(lang, "no_suggestion"), &[("key", s.key.clone())]),
        };
        out.push_str(&format!("\n{shown:<29} {:<14} {:<13} {suggestion}", s.grafana_type, s.uses));
    }
    out
}

/// `--list-sources --output json`: the file's sources, each with the Kalzit source proposed
/// (`suggested: { id, name }`, null when there is none), as the text output shows them.
pub fn sources_json(file: &[super::grafana::FileSource], sources: &[OrgSource]) -> Value {
    let list: Vec<Value> = file
        .iter()
        .map(|s| {
            let mut entry = serde_json::to_value(s).unwrap_or_else(|_| json!({}));
            entry["suggested"] = suggest(s, sources).map_or(Value::Null, |k| json!({ "id": k.id, "name": k.name }));
            entry
        })
        .collect();
    json!({ "sources": list })
}

/// What `kalzit provision import-grafana` is asked to do.
pub struct GrafanaImport {
    pub file: PathBuf,
    pub mapping: BTreeMap<String, String>,
    pub inputs: BTreeMap<String, String>,
    pub folder_id: Option<String>,
    pub dry_run: bool,
    pub replace: Option<String>,
    /// With `replace`: the version of that dashboard the caller saw.
    pub replace_version: Option<i64>,
    pub list_sources: bool,
}

/// The file with the constants given by `--input` filled in (`__inputs` of type `constant`).
fn with_inputs(mut dashboard: Value, inputs: &BTreeMap<String, String>) -> Value {
    let fill = |list: &mut Value| {
        for i in list.as_array_mut().into_iter().flatten() {
            if i["type"] == json!("constant")
                && let Some(value) = i["name"].as_str().and_then(|n| inputs.get(n.trim()))
            {
                i["value"] = json!(value);
            }
        }
    };
    if dashboard.get("__inputs").is_some() {
        fill(&mut dashboard["__inputs"]);
    } else if dashboard.pointer("/dashboard/__inputs").is_some() {
        fill(&mut dashboard["dashboard"]["__inputs"]);
    }
    dashboard
}

/// `kalzit provision import-grafana`: what the import screens do, through the same API and
/// rights. `replace` saves into an earlier import of the same Grafana dashboard (owner decision
/// D5), checked against the version the caller saw (`--replace-version`, else the version it has
/// when the command starts); the placeholder of skipped panels follows the system language.
pub async fn import_grafana(conn: &Connection, job: GrafanaImport) -> Result<String> {
    let GrafanaImport { file, mapping, inputs, folder_id, dry_run, replace, replace_version, list_sources } = job;
    let file = file.as_path();
    let lang = system_lang();
    let org = conn.org.clone().context("name the organization with --org")?;
    let text = std::fs::read(file).with_context(|| format!("reading {}", file.display()))?;
    let dashboard: Value = serde_json::from_slice(&text).with_context(|| format!("{} is not JSON", file.display()))?;
    let dashboard = with_inputs(dashboard, &inputs);
    let client = client(&conn.server)?;
    let org_list = if list_sources || !mapping.is_empty() { org_sources(&client, &org).await? } else { Vec::new() };
    if list_sources {
        let file_list = super::grafana::file_sources(&dashboard).map_err(|e| anyhow::anyhow!("{e}"))?;
        if conn.json {
            return Ok(pretty(&sources_json(&file_list, &org_list)));
        }
        return Ok(sources_text(lang, &file_list, &org_list));
    }
    let mapping = resolve_mapping(&mapping, &org_list, lang)?;
    let placeholder = if lang == Lang::De { super::grafana::PLACEHOLDER_DE } else { super::grafana::PLACEHOLDER_EN };
    let mut body = json!({ "dashboard": dashboard, "datasources": mapping, "folderId": folder_id, "dryRun": dry_run,
                           "placeholder": placeholder });
    if let Some(id) = &replace {
        body["replace"] = json!(id);
        // The version the caller saw: a save in between answers `version_conflict`.
        let version = match replace_version {
            Some(v) => v,
            None => {
                let url = client.url(&org, &["dashboards", id], None)?;
                let current = client.call(Method::GET, url, None).await?;
                current["version"].as_i64().context("reading the server's answer: the dashboard has no version")?
            }
        };
        body["replaceVersion"] = json!(version);
    }
    let url = client.url(&org, &["dashboards", "import", "grafana"], None)?;
    let answer = client.call(Method::POST, url, Some(&body)).await?;
    if conn.json {
        return Ok(pretty(&answer));
    }
    let report: ImportReport =
        serde_json::from_value(answer["report"].clone()).context("reading the server's answer")?;
    let mut out = report_text(lang, &report);
    out.push('\n');
    if replace.is_none()
        && let (Some(id), Some(title)) =
            (answer["previous"]["dashboardId"].as_str(), answer["previous"]["title"].as_str())
    {
        let key = if answer["previous"]["canReplace"] == json!(true) { "previous" } else { "previous_copy_only" };
        let version = answer["previous"]["version"].as_i64().unwrap_or_default().to_string();
        out.push_str(&fill(
            t(lang, key),
            &[("id", id.to_string()), ("title", title.to_string()), ("version", version)],
        ));
        out.push('\n');
    }
    match (answer["dashboard"]["id"].as_str(), &replace) {
        (Some(id), Some(_)) => out.push_str(&fill(t(lang, "replaced"), &[("id", id.to_string())])),
        (Some(id), None) => out.push_str(&fill(t(lang, "imported"), &[("id", id.to_string())])),
        (None, _) => out.push_str(t(lang, "dry_run")),
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::provisioning::ResourceKind;
    use crate::provisioning::engine::{Change, Counts};

    #[test]
    fn plans_read_in_both_languages() {
        let plan = Plan {
            org_id: "o".into(),
            set: "default".into(),
            prune: false,
            changes: vec![Change {
                kind: ResourceKind::Dashboard,
                uid: "ops".into(),
                name: "Ops".into(),
                action: Action::Update,
                resource_id: Some("x".into()),
                path: "dashboards/ops.yaml".into(),
                drifted: true,
                fields: vec!["model.panels".into()],
            }],
            counts: Counts { update: 1, drifted: 1, orphaned: 1, ..Counts::default() },
        };
        let en = plan_text(Lang::En, &plan);
        assert!(en.starts_with("update       Dashboard   ops"), "{en}");
        assert!(
            en.contains("[drifted] (model.panels)") && en.contains("1 to update") && en.contains("--prune"),
            "{en}"
        );
        let de = plan_text(Lang::De, &plan);
        assert!(de.starts_with("ändern") && de.contains("[abgewichen]") && de.contains("1 ändern"), "{de}");
    }

    #[test]
    fn secret_files_stay_in_the_sets_folder() {
        let outer = tempfile::tempdir().unwrap();
        let set = outer.path().join("set");
        std::fs::create_dir_all(set.join("secrets")).unwrap();
        std::fs::write(set.join("secrets").join("pg.txt"), "geheim\r\n").unwrap();
        std::fs::write(outer.path().join("outside.txt"), "draussen").unwrap();
        let roots = SecretRoots::new(&set, &[]).unwrap();
        assert_eq!(read_secret_file(&roots, "secrets/pg.txt").unwrap(), "geheim");
        assert_eq!(read_secret_file(&roots, "./secrets/pg.txt").unwrap(), "geheim");
        // An absolute path into the set's folder is inside it.
        let own = set.join("secrets").join("pg.txt");
        assert_eq!(read_secret_file(&roots, own.to_str().unwrap()).unwrap(), "geheim");
        // `..` is refused before anything is read.
        for bad in ["../outside.txt", "secrets/../../outside.txt"] {
            let e = read_secret_file(&roots, bad).unwrap_err().to_string();
            assert!(e.contains("without .."), "{bad}: {e}");
        }
        // Without --secret-dir an absolute path outside the folder is refused.
        let outside = outer.path().join("outside.txt");
        let e = read_secret_file(&roots, outside.to_str().unwrap()).unwrap_err().to_string();
        assert!(e.contains("outside the set's folder"), "{e}");
        // A folder is not a file; a missing file is an error.
        assert!(read_secret_file(&roots, "secrets").unwrap_err().to_string().contains("not a regular file"));
        assert!(read_secret_file(&roots, "secrets/none.txt").is_err());
        // The size is counted while reading, not taken from the file system.
        let big = usize::try_from(document::MAX_SECRET_FILE_BYTES).unwrap() + 1;
        std::fs::write(set.join("big.txt"), vec![b'a'; big]).unwrap();
        assert!(read_secret_file(&roots, "big.txt").unwrap_err().to_string().contains("larger than"));
        // A file with a second name (a hard link) is refused under either name.
        std::fs::write(outer.path().join("elsewhere.txt"), "anderswo").unwrap();
        std::fs::hard_link(outer.path().join("elsewhere.txt"), set.join("hard.txt")).unwrap();
        assert!(read_secret_file(&roots, "hard.txt").unwrap_err().to_string().contains("hard link"));
        // Where the opened file really is: inside the folder, with links resolved.
        let file = std::fs::File::open(set.join("secrets").join("pg.txt")).unwrap();
        let real = opened_path(&file, &set.join("secrets").join("pg.txt")).unwrap();
        assert_eq!(real, std::fs::canonicalize(set.join("secrets").join("pg.txt")).unwrap());
        assert!(is_system_path(Path::new(if cfg!(windows) { r"\\.\PhysicalDrive0" } else { "/proc/self/environ" })));
        assert!(!is_system_path(&set));
    }

    #[test]
    fn secret_dirs_given_on_the_command_line_are_read() {
        let outer = tempfile::tempdir().unwrap();
        let set = outer.path().join("set");
        let mounted = outer.path().join("run-secrets");
        let other = outer.path().join("other");
        for dir in [&set, &mounted, &other] {
            std::fs::create_dir_all(dir).unwrap();
        }
        std::fs::write(mounted.join("pg_password"), "aus dem Container\n").unwrap();
        std::fs::write(other.join("pw"), "nicht erlaubt").unwrap();
        let in_mounted = mounted.join("pg_password");
        let in_other = other.join("pw");
        // Not given: refused.
        let roots = SecretRoots::new(&set, &[]).unwrap();
        assert!(read_secret_file(&roots, in_mounted.to_str().unwrap()).is_err());
        // Given: read, and only there.
        let roots = SecretRoots::new(&set, std::slice::from_ref(&mounted)).unwrap();
        assert_eq!(read_secret_file(&roots, in_mounted.to_str().unwrap()).unwrap(), "aus dem Container");
        let e = read_secret_file(&roots, in_other.to_str().unwrap()).unwrap_err().to_string();
        assert!(e.contains("--secret-dir"), "{e}");
        // On Windows the comparison ignores case, as its file names do.
        if cfg!(windows) {
            let upper = in_mounted.to_str().unwrap().to_uppercase();
            assert_eq!(read_secret_file(&roots, &upper).unwrap(), "aus dem Container");
        }
        // A folder that does not exist, a file, and Kalzit's own folders are no secret folders.
        assert!(SecretRoots::new(&set, &[outer.path().join("none")]).is_err());
        assert!(SecretRoots::new(&set, std::slice::from_ref(&in_other)).is_err());
        let own = outer.path().join("kalzit-data");
        std::fs::create_dir_all(&own).unwrap();
        assert!(SecretRoots::new(&set, &[own]).is_err());
        if cfg!(unix) {
            assert!(SecretRoots::new(&set, &[PathBuf::from("/proc/self")]).is_err());
        }
    }

    #[cfg(unix)]
    #[test]
    fn links_out_of_the_sets_folder_are_refused() {
        let outer = tempfile::tempdir().unwrap();
        let set = outer.path().join("set");
        std::fs::create_dir_all(set.join("secrets")).unwrap();
        std::fs::write(set.join("secrets").join("pg.txt"), "geheim").unwrap();
        std::fs::write(outer.path().join("secrets.key"), "schluessel").unwrap();
        std::os::unix::fs::symlink(outer.path().join("secrets.key"), set.join("key.txt")).unwrap();
        std::os::unix::fs::symlink("/proc/self/environ", set.join("env.txt")).unwrap();
        std::os::unix::fs::symlink(outer.path(), set.join("up")).unwrap();
        std::os::unix::fs::symlink("secrets/pg.txt", set.join("inside.txt")).unwrap();
        let roots = SecretRoots::new(&set, &[]).unwrap();
        for bad in ["key.txt", "env.txt", "up/secrets.key"] {
            let e = read_secret_file(&roots, bad).unwrap_err().to_string();
            assert!(e.contains("outside the set's folder"), "{bad}: {e}");
        }
        // A link that stays inside the folder is read.
        assert_eq!(read_secret_file(&roots, "inside.txt").unwrap(), "geheim");
        // A named pipe would block the reader: refused before it is opened.
        let fifo = set.join("pipe");
        let c = std::ffi::CString::new(fifo.to_str().unwrap()).unwrap();
        // SAFETY: a valid NUL-terminated path and a plain mode.
        assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o600) }, 0);
        assert!(read_secret_file(&roots, "pipe").unwrap_err().to_string().contains("not a regular file"));
    }

    #[cfg(unix)]
    #[test]
    fn links_out_of_a_secret_dir_are_refused() {
        let outer = tempfile::tempdir().unwrap();
        let set = outer.path().join("set");
        let mounted = outer.path().join("mounted");
        std::fs::create_dir_all(&set).unwrap();
        std::fs::create_dir_all(&mounted).unwrap();
        std::fs::write(mounted.join("pg"), "geheim").unwrap();
        std::fs::write(outer.path().join("secrets.key"), "schluessel").unwrap();
        std::os::unix::fs::symlink(outer.path().join("secrets.key"), mounted.join("key")).unwrap();
        std::os::unix::fs::symlink("/proc/self/environ", mounted.join("env")).unwrap();
        // A link from the set's folder into the secret folder stays allowed.
        std::os::unix::fs::symlink(mounted.join("pg"), set.join("pg.txt")).unwrap();
        let roots = SecretRoots::new(&set, std::slice::from_ref(&mounted)).unwrap();
        for bad in ["key", "env"] {
            let path = mounted.join(bad);
            let e = read_secret_file(&roots, path.to_str().unwrap()).unwrap_err().to_string();
            assert!(e.contains("outside the set's folder"), "{bad}: {e}");
        }
        assert_eq!(read_secret_file(&roots, mounted.join("pg").to_str().unwrap()).unwrap(), "geheim");
        assert_eq!(read_secret_file(&roots, "pg.txt").unwrap(), "geheim");
    }

    #[test]
    fn values_of_kalzits_own_variables_are_never_sent() {
        let env = |pairs: &[(&str, &str)]| -> Vec<(std::ffi::OsString, std::ffi::OsString)> {
            pairs.iter().map(|(n, v)| ((*n).into(), (*v).into())).collect()
        };
        let own = env(&[("KALZIT_API_TOKEN", "kz_sa_0123456789"), ("KALZIT_LANG", "de"), ("PG_PASS", "geheim123")]);
        let secrets = |pairs: &[(&str, &str)]| -> BTreeMap<String, String> {
            pairs.iter().map(|(k, v)| ((*k).to_string(), (*v).to_string())).collect()
        };
        assert!(refuse_own_values(&secrets(&[("PG_PASS", "geheim123"), ("file:pw", "de")]), own.clone()).is_ok());
        let environ = "PATH=/bin\0KALZIT_API_TOKEN=kz_sa_0123456789\0";
        let e = refuse_own_values(&secrets(&[("file:env.txt", environ)]), own.clone()).unwrap_err().to_string();
        assert!(e.contains("KALZIT_API_TOKEN") && !e.contains("kz_sa_0123456789"), "{e}");
        assert!(refuse_own_values(&secrets(&[("OTHER", "kz_sa_0123456789")]), own).is_err());
    }

    fn source(id: &str, name: &str, kind: &str, is_default: bool) -> OrgSource {
        OrgSource { id: id.into(), name: name.into(), kind: kind.into(), is_default, query: true }
    }

    #[test]
    fn mappings_take_names_and_sources_are_suggested() {
        let org = [
            source("01", "Prometheus", "prometheus", true),
            source("02", "Shop DB", "postgres", false),
            source("03", "Logs", "loki", false),
            source("04", "logs", "loki", false),
        ];
        let raw = ["a=01".into(), "b=shop db".into(), "c=unknown".into()];
        let m = resolve_mapping(&parse_mapping(&raw, Lang::En).unwrap(), &org, Lang::En).unwrap();
        assert_eq!((m["a"].as_str(), m["b"].as_str(), m["c"].as_str()), ("01", "02", "unknown"));
        let d = parse_mapping(&["d=Logs".into()], Lang::En).unwrap();
        let e = resolve_mapping(&d, &org, Lang::En).unwrap_err().to_string();
        assert!(e.contains("03, 04"), "{e}");
        let e = resolve_mapping(&d, &org, Lang::De).unwrap_err().to_string();
        assert_eq!(e, "--map d=Logs: 2 Datenquellen heißen so (03, 04); gib die ID an");

        let inputs = parse_inputs(&["CLUSTER=eu-1".into(), "EMPTY=".into()], Lang::En).unwrap();
        assert_eq!((inputs["CLUSTER"].as_str(), inputs["EMPTY"].as_str()), ("eu-1", ""));
        assert!(parse_inputs(&["novalue".into()], Lang::En).is_err());
        let e = parse_inputs(&["novalue".into()], Lang::De).unwrap_err().to_string();
        assert_eq!(e, "--input novalue: erwartet NAME=WERT");
        let filled = with_inputs(
            json!({ "__inputs": [{ "name": "CLUSTER", "type": "constant", "value": "x" },
                                 { "name": "DS_P", "type": "datasource" }] }),
            &inputs,
        );
        assert_eq!(filled["__inputs"][0]["value"], "eu-1");
        assert!(filled["__inputs"][1].get("value").is_none());

        let file = |key: &str, label: &str, kind: Option<&str>| FileSourceT {
            key: key.into(),
            label: label.into(),
            grafana_type: kind.unwrap_or("x").into(),
            kind: kind.map(Into::into),
            uses: 2,
        };
        let list = [
            file("default", "", None),
            file("${DS_SHOP}", "shop db", Some("postgres")),
            file("loki-uid", "Loki", Some("loki")),
            file("graphite", "graphite", None),
        ];
        let text = sources_text(Lang::En, &list, &org);
        assert!(text.contains("(default data source)") && text.contains("--map default=01"), "{text}");
        assert!(text.contains("--map ${DS_SHOP}=02"), "{text}");
        // Two Loki sources and none named Loki: no guess.
        assert!(text.contains("none: pick one with --map loki-uid=NAME_OR_ID"), "{text}");
        assert!(text.contains("--map graphite=NAME_OR_ID"), "{text}");
        assert_eq!(sources_text(Lang::De, &[], &org), "Die Datei nennt keine Datenquelle.");
        // The JSON output carries the same proposal per source.
        let listed = sources_json(&list, &org);
        let listed = listed["sources"].as_array().unwrap();
        assert_eq!(listed[0]["suggested"], json!({ "id": "01", "name": "Prometheus" }));
        assert_eq!(listed[1]["suggested"], json!({ "id": "02", "name": "Shop DB" }));
        assert_eq!((listed[2]["suggested"].clone(), listed[3]["suggested"].clone()), (Value::Null, Value::Null));
        assert_eq!(listed[1]["key"], "${DS_SHOP}");
    }

    use super::super::grafana::FileSource as FileSourceT;

    #[test]
    fn mappings_and_servers_are_checked() {
        let m = parse_mapping(&["prom-uid=0199".into(), "${DS_PG}=0200".into()], Lang::En).unwrap();
        assert_eq!(m["${DS_PG}"], "0200");
        assert!(parse_mapping(&["nothing".into()], Lang::En).is_err());
        assert!(parse_mapping(&["=x".into()], Lang::En).is_err());
        let e = parse_mapping(&["=x".into()], Lang::De).unwrap_err().to_string();
        assert_eq!(e, "--map =x: erwartet GRAFANA=KALZIT_DATENQUELLE");
        let token = || "kz_sa_test".to_string();
        assert!(client_with("https://kalzit.example.com", String::new()).is_err());
        assert!(client_with("http://kalzit.example.com", token()).is_err());
        assert!(client_with("http://127.0.0.1:3001", token()).is_ok());
        let c = client_with("https://kalzit.example.com/sub", token()).unwrap();
        let org = "0199a0b1-2c3d-7e4f-8a9b-0c1d2e3f4a5b";
        assert_eq!(
            c.url(org, &["provisioning", "plan"], None).unwrap().as_str(),
            format!("https://kalzit.example.com/sub/api/orgs/{org}/provisioning/plan")
        );
        // An organization id cannot change the route: it must be a UUID.
        for bad in [format!("{org}/provisioning/apply#"), org.to_uppercase(), "../admin".into(), String::new()] {
            assert!(c.url(&bad, &["provisioning", "plan"], None).is_err(), "{bad}");
            assert!(check_org_id(&bad).is_err());
        }
        let url = c.url(org, &["provisioning", "export"], Some(("set", "a b&c#d"))).unwrap();
        assert_eq!(url.query(), Some("set=a+b%26c%23d"));
        assert!(url.fragment().is_none());
    }
}
