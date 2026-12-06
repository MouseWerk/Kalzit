use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Duration;

use clap::{Parser, Subcommand};
use kalzit::config::{Config, LogConfig, error_for_shared_log};
use kalzit::server::Outcome;
use kalzit::service::ServiceOptions;
use kalzit::updates::boot::{self, Boot};
use tracing_subscriber::EnvFilter;

#[derive(Parser)]
#[command(name = "kalzit", version, about = "Kalzit: visualize and analyze your data")]
struct Cli {
    /// Configuration file (default: ./kalzit.toml, then the system location).
    #[arg(long, short, global = true, env = "KALZIT_CONFIG")]
    config: Option<PathBuf>,

    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand)]
enum Command {
    /// Run the server (the default).
    Serve,
    /// Read and validate the configuration, then exit.
    CheckConfig,
    /// Ask the running server on this machine whether it is ready (exit code 0), for container
    /// health checks. Uses the plain HTTP listener.
    Healthcheck,
    /// Print the one-time setup code of the first start from the data directory. Needs the rights
    /// of the file: an elevated prompt on Windows, sudo on Linux. Prints nothing once setup is done.
    SetupCode {
        /// Print the setup page's address with the code in its fragment instead, to open in a
        /// browser on this machine; the page fills in the code.
        #[arg(long)]
        url: bool,
    },
    /// Manage the key that encrypts data source secrets.
    Secrets {
        #[command(subcommand)]
        action: SecretsCommand,
    },
    /// Backups taken by Kalzit (docs/guide/backup.md).
    Backup {
        #[command(subcommand)]
        action: BackupCommand,
    },
    /// Kalzit's own database.
    Db {
        #[command(subcommand)]
        action: DbCommand,
    },
    /// Install updates from the command line (where the server does not install on its own).
    Update {
        #[command(subcommand)]
        action: UpdateCommand,
    },
    /// Run Kalzit as a Windows service (account NT SERVICE\Kalzit). Install, uninstall and the
    /// steps of the MSI package need an elevated prompt.
    Service {
        #[command(subcommand)]
        action: ServiceCommand,
    },
    /// Provisioning sets: dashboards, data sources, roles and alert rules as files, planned,
    /// applied and exported through a running server's API (token in KALZIT_API_TOKEN).
    Provision {
        #[command(subcommand)]
        action: ProvisionCommand,
    },
    /// Import dashboards of other tools through a running server's API (token in
    /// KALZIT_API_TOKEN); `kalzit import grafana` is `kalzit provision import-grafana`.
    Import {
        #[command(subcommand)]
        action: ImportCommand,
    },
    /// Start a test program in the plugin sandbox and list the protections in force (Linux).
    /// Run it as the service account, or inside the service, to see what plugins get there.
    SandboxCheck,
    /// The test program of `sandbox-check`: prints its own capability sets.
    #[command(hide = true)]
    SandboxProbe,
}

#[derive(Subcommand)]
enum ServiceCommand {
    /// Create the service "Kalzit" for this program, write the configuration (unless it exists),
    /// secure the data folder and start the service.
    Install {
        #[command(flatten)]
        options: ServiceOptions,
        /// Set everything up, but do not start the service.
        #[arg(long)]
        no_start: bool,
    },
    /// Stop and remove the service and its firewall rule. The data and the configuration stay.
    Uninstall {
        /// Also remove the data folder and the configuration file.
        #[arg(long)]
        remove_data: bool,
    },
    /// Run as the service; the Windows service manager starts this.
    Run,
    /// The MSI package's setup step for a service it created (configuration, data folder,
    /// recovery, firewall).
    #[command(hide = true)]
    Configure {
        #[command(flatten)]
        options: ServiceOptions,
        /// The installed program (the MSI runs this step from its own copy of kalzit.exe).
        #[arg(long, value_name = "FILE")]
        program: Option<String>,
    },
    /// The MSI package's step before it removes the program (firewall rule, data on request).
    #[command(hide = true)]
    Cleanup {
        #[arg(long, value_name = "1|0", default_value = "0")]
        remove_data: String,
    },
}

/// Folders besides the set's folder that secret files may come from.
#[derive(clap::Args)]
struct SecretDirArgs {
    /// A folder outside the set that `fromFile` secrets may name with an absolute path, such as
    /// /run/secrets; repeat for more. Links must stay inside it. In the variable, separate folders
    /// with commas.
    #[arg(long = "secret-dir", env = "KALZIT_PROVISION_SECRET_DIRS", value_delimiter = ',', value_name = "DIR")]
    secret_dirs: Vec<PathBuf>,
}

/// Where the server is and what to print.
#[derive(clap::Args)]
struct RemoteArgs {
    /// The server, such as https://kalzit.example.com (plain http only to this machine).
    #[arg(long, env = "KALZIT_API_URL", value_name = "URL")]
    server: String,
    /// The organization's id; else the id in the folder's org.yaml.
    #[arg(long, value_name = "ID")]
    org: Option<String>,
    /// `text` in the system language, or `json` with English field names.
    #[arg(long, value_enum, default_value = "text")]
    output: OutputFormat,
}

#[derive(Clone, Copy, clap::ValueEnum)]
enum OutputFormat {
    Text,
    Json,
}

impl RemoteArgs {
    fn connection(&self) -> kalzit::provisioning::cli::Connection {
        kalzit::provisioning::cli::Connection {
            server: self.server.clone(),
            org: self.org.clone(),
            json: matches!(self.output, OutputFormat::Json),
            secret_dirs: Vec::new(),
        }
    }
}

#[derive(Subcommand)]
enum ProvisionCommand {
    /// Show what an apply of the folder would change, without changing anything.
    Plan {
        /// The set's folder (org.yaml and the resource files below it).
        dir: PathBuf,
        /// The provisioning set; else `set` in org.yaml, else `default`.
        #[arg(long)]
        set: Option<String>,
        /// Plan deleting the set's resources whose files are gone.
        #[arg(long)]
        prune: bool,
        /// Exit with 0 when nothing would change, 2 when something would, 1 on an error.
        #[arg(long)]
        exit_code: bool,
        #[command(flatten)]
        secrets: SecretDirArgs,
        #[command(flatten)]
        remote: RemoteArgs,
    },
    /// Apply the folder, all or nothing in one transaction.
    Apply {
        dir: PathBuf,
        #[arg(long)]
        set: Option<String>,
        /// Delete the set's resources whose files are gone; without it they stay, read-only.
        #[arg(long)]
        prune: bool,
        #[command(flatten)]
        secrets: SecretDirArgs,
        #[command(flatten)]
        remote: RemoteArgs,
    },
    /// Write the organization's resources as files of the set (secrets as references).
    Export {
        dir: PathBuf,
        #[arg(long)]
        set: Option<String>,
        #[command(flatten)]
        remote: RemoteArgs,
    },
    /// Convert a Grafana dashboard JSON and save it as a Kalzit dashboard with its report.
    ImportGrafana(GrafanaArgs),
}

#[derive(Subcommand)]
enum ImportCommand {
    /// The same as `kalzit provision import-grafana`.
    Grafana(GrafanaArgs),
}

#[derive(clap::Args)]
struct GrafanaArgs {
    file: PathBuf,
    /// A Grafana data source (uid, name, ${DS_X} input, or `default`) and the Kalzit data source
    /// it becomes, by id or name: --map prom-uid=0199... or --map prom-uid=Prometheus; repeat for
    /// each. --list-sources shows what the file names and a suggestion for each.
    #[arg(long = "map", value_name = "GRAFANA=KALZIT")]
    map: Vec<String>,
    /// The value of a constant the file asks for (`__inputs` of type constant); repeat for each.
    #[arg(long = "input", value_name = "NAME=VALUE")]
    input: Vec<String>,
    /// List the data sources the file names, their uses and the Kalzit source suggested for each;
    /// imports nothing.
    #[arg(long, conflicts_with_all = ["dry_run", "replace"])]
    list_sources: bool,
    /// The folder to put the dashboard in; the top level without it.
    #[arg(long, value_name = "ID")]
    folder_id: Option<String>,
    /// Convert and report, but save nothing.
    #[arg(long)]
    dry_run: bool,
    /// Save as a new version of this dashboard, an earlier import of the same Grafana dashboard
    /// (a dry run names it), instead of a new one.
    #[arg(long, value_name = "DASHBOARD_ID", conflicts_with = "folder_id")]
    replace: Option<String>,
    /// With --replace: the version of that dashboard you checked; a save in between stops the
    /// import. Without it, the version the dashboard has when the command starts.
    #[arg(long, value_name = "VERSION", requires = "replace")]
    replace_version: Option<i64>,
    #[command(flatten)]
    remote: RemoteArgs,
}

#[derive(Subcommand)]
enum SecretsCommand {
    /// Re-encrypt every stored secret with a new key. Stop the server first.
    Rotate,
}

#[derive(Subcommand)]
enum BackupCommand {
    /// Put a backup back: the database (SQLite), acme/ and plugins/; the backup's kalzit.toml is
    /// written next to the data as kalzit.toml.restored. Stop the server first; an encrypted
    /// backup needs the secrets key it was taken with.
    Restore {
        /// The backup file (kalzit-backup-....zip or .zip.enc).
        file: std::path::PathBuf,
        /// Confirms that the current database and folders are replaced.
        #[arg(long)]
        yes: bool,
    },
}

#[derive(Subcommand)]
enum DbCommand {
    /// Copy all data from the configured SQLite database into a new, empty PostgreSQL database
    /// (one way). Stop the server first; the copy needs the same secrets key as the server.
    Copy {
        /// The PostgreSQL database to copy into (postgres://user@host/database). Leave the
        /// password out and set PGPASSWORD (or use a .pgpass file), so it never shows in the
        /// process list or the shell history.
        #[arg(long, env = "KALZIT_DB_COPY_TARGET", hide_env_values = true, value_name = "URL")]
        to: String,
    },
}

#[derive(Subcommand)]
enum UpdateCommand {
    /// Show the installed version, the release ready to install and the kept versions.
    Status,
    /// Install the downloaded or uploaded release. Stop the server first, start it afterwards.
    Apply {
        /// PostgreSQL: you backed the database up yourself (Kalzit cannot).
        #[arg(long)]
        acknowledge_no_backup: bool,
    },
    /// Return to a kept version. Stop the server first, start it afterwards.
    Rollback {
        version: String,
        /// Put back the database backup taken when that version was left (needed when the
        /// database changed since; what changed since is lost).
        #[arg(long)]
        restore_database: bool,
    },
}

fn main() -> ExitCode {
    // One rustls crypto provider for the whole process (ring), before any TLS client or server
    // is built; libraries that would pick another one use this.
    // Windows: DLLs loaded at run time come from System32 only, never from the program folder.
    #[cfg(windows)]
    kalzit::service::restrict_dll_search();
    let _ = rustls::crypto::ring::default_provider().install_default();
    // Panics reach the log (and the event log's note) once logging is set up.
    kalzit::panic_log::install();
    let cli = Cli::parse();
    // Runs inside the sandbox, where no configuration is readable.
    if matches!(cli.command, Some(Command::SandboxProbe)) {
        println!("{}", kalzit::plugins::sandbox::probe());
        return ExitCode::SUCCESS;
    }
    let command = match cli.command.unwrap_or(Command::Serve) {
        Command::Serve => return serve(cli.config.as_deref(), Logging::Console),
        Command::Service { action } => return service(action, cli.config),
        // Clients of a running server: they need no configuration of their own.
        Command::Provision { action } => return provision(action),
        Command::Import { action } => return import(action),
        other => other,
    };
    let config = match Config::load(cli.config.as_deref()) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("kalzit: configuration error: {e:#}");
            return ExitCode::from(2);
        }
    };
    match command {
        Command::Serve | Command::Service { .. } | Command::Provision { .. } | Command::Import { .. } => {
            unreachable!("handled above")
        }
        Command::CheckConfig => {
            for warning in &config.warnings {
                eprintln!("kalzit: warning: {warning}");
            }
            println!("configuration is valid; data directory {}", config.paths.data_dir.display());
            ExitCode::SUCCESS
        }
        Command::Healthcheck => {
            let Some(addr) = config.http_addr() else {
                eprintln!("kalzit: no plain HTTP listener (server.http_addr) to check");
                return ExitCode::FAILURE;
            };
            match kalzit::routes::health::probe(addr, Duration::from_secs(5)) {
                Ok(()) => ExitCode::SUCCESS,
                Err(e) => {
                    eprintln!("kalzit: not ready: {e}");
                    ExitCode::FAILURE
                }
            }
        }
        Command::SetupCode { url } => {
            let fixed = std::env::var("KALZIT_SETUP_TOKEN").is_ok_and(|v| !v.trim().is_empty());
            let answer = kalzit::routes::setup::code_command(&config.paths.data_dir, fixed);
            if let Some(code) = &answer.code {
                if !url {
                    println!("{code}");
                } else if let Some(link) = kalzit::routes::setup::setup_link(&config, code) {
                    println!("{link}");
                } else {
                    eprintln!("kalzit: no listener (server.http_addr or server.https_addr) for a setup link");
                    return ExitCode::FAILURE;
                }
            }
            if let Some(message) = &answer.message {
                eprintln!("{message}");
            }
            if answer.success { ExitCode::SUCCESS } else { ExitCode::FAILURE }
        }
        Command::Secrets { action: SecretsCommand::Rotate } => {
            init_logging(&config.log);
            let Some(runtime) = runtime() else { return ExitCode::FAILURE };
            match runtime.block_on(kalzit::secrets::rotate(&config)) {
                Ok(rotation) => {
                    println!("{rotation}");
                    ExitCode::SUCCESS
                }
                Err(e) => {
                    eprintln!("kalzit: rotating the secrets key failed: {e:#}");
                    ExitCode::FAILURE
                }
            }
        }
        Command::Backup { action: BackupCommand::Restore { file, yes } } => {
            if !yes {
                eprintln!(
                    "kalzit: restoring replaces the database, acme/ and plugins/ of {}; run again with --yes",
                    config.paths.data_dir.display()
                );
                return ExitCode::FAILURE;
            }
            init_logging(&config.log);
            let now =
                std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
            match kalzit::backups::restore::restore(&config, &file, now) {
                Ok(done) => {
                    println!("{done}");
                    ExitCode::SUCCESS
                }
                Err(e) => {
                    eprintln!("kalzit: restoring the backup failed: {e:#}");
                    ExitCode::FAILURE
                }
            }
        }
        Command::Db { action: DbCommand::Copy { to } } => {
            init_logging(&config.log);
            let Some(runtime) = runtime() else { return ExitCode::FAILURE };
            match runtime.block_on(kalzit::db_copy::copy(&config, &to)) {
                Ok(summary) => {
                    println!("{summary}");
                    ExitCode::SUCCESS
                }
                Err(e) => {
                    eprintln!("kalzit: copying the database failed: {e:#}");
                    ExitCode::FAILURE
                }
            }
        }
        Command::Update { action } => {
            init_logging(&config.log);
            let Some(runtime) = runtime() else { return ExitCode::FAILURE };
            let result = match action {
                UpdateCommand::Status => Ok(kalzit::updates::cli::status(&config)),
                UpdateCommand::Apply { acknowledge_no_backup } => {
                    runtime.block_on(kalzit::updates::cli::apply(&config, acknowledge_no_backup))
                }
                UpdateCommand::Rollback { version, restore_database } => {
                    runtime.block_on(kalzit::updates::cli::rollback(&config, &version, restore_database))
                }
            };
            match result {
                Ok(text) => {
                    println!("{}", text.trim_end());
                    ExitCode::SUCCESS
                }
                Err(e) => {
                    eprintln!("kalzit: {e:#}");
                    ExitCode::FAILURE
                }
            }
        }
        Command::SandboxProbe => unreachable!("handled before the configuration loads"),
        Command::SandboxCheck => {
            let Some(runtime) = runtime() else { return ExitCode::FAILURE };
            match runtime.block_on(kalzit::plugins::sandbox::check()) {
                Ok(report) => {
                    println!("{report}");
                    ExitCode::SUCCESS
                }
                Err(e) => {
                    eprintln!("kalzit: {e:#}");
                    ExitCode::FAILURE
                }
            }
        }
    }
}

/// Where `serve` logs: the console, or as the Windows service a file in the data directory, with
/// errors (and what happens before that file is open) also in the Windows event log.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Logging {
    Console,
    #[cfg(windows)]
    Service,
}

impl Logging {
    /// An error that ends the start; tracing may not be set up yet.
    fn fatal(self, message: &str) {
        self.fatal_shared(message, message);
    }

    /// `fatal` with `shared` as the text for the Windows event log while tracing is not set up
    /// (once it is, its event log layer decides what goes there).
    fn fatal_shared(self, message: &str, shared: &str) {
        match self {
            Logging::Console => {
                let _ = shared;
                eprintln!("kalzit: {message}");
            }
            #[cfg(windows)]
            Logging::Service => {
                if tracing::dispatcher::has_been_set() {
                    tracing::error!("{message}");
                } else {
                    kalzit::service::event_log_error(shared);
                }
            }
        }
    }

    fn init(self, cfg: &LogConfig, data_dir: &Path) {
        match self {
            Logging::Console => init_logging(cfg),
            #[cfg(windows)]
            Logging::Service => match kalzit::service::LogFile::open(data_dir) {
                Ok(file) => init_logging_to(cfg, data_dir.join("logs"), true, move || file.clone()),
                Err(e) => {
                    // The one entry with the path and the error; the start's own messages follow
                    // it, and once the server serves only short notes do.
                    kalzit::service::event_log_error(&format!(
                        "Kalzit cannot write its log in {}: {e:#}",
                        data_dir.display()
                    ));
                    init_logging_to(cfg, data_dir.join("logs"), false, std::io::sink);
                }
            },
        }
        #[cfg(not(windows))]
        let _ = data_dir;
    }
}

/// `kalzit serve`, and the Windows service's run.
fn serve(config_path: Option<&Path>, logging: Logging) -> ExitCode {
    let config = match Config::load(config_path) {
        Ok(c) => c,
        Err(e) => {
            // The event log is readable by every local user, and a TOML error quotes the line of
            // the file (a password, a database URL): it gets the position only.
            logging.fatal_shared(
                &format!("configuration error: {e:#}"),
                &format!("configuration error: {} (run kalzit check-config for the details)", error_for_shared_log(&e)),
            );
            // The first start of a new version that refuses the configuration returns to the
            // previous version, which accepted it.
            if let Some(data_dir) = Config::data_dir_hint(config_path) {
                // The configured logging did not load; the return is reported with the defaults.
                logging.init(&LogConfig::default(), &data_dir);
                if let Some(exe) = boot::after_config_error(&data_dir, &format!("{e:#}")) {
                    logging.fatal(&format!(
                        "this version refused the configuration after an update; returning to the previous version \
                         ({})",
                        exe.display()
                    ));
                    return kalzit::updates::platform::relaunch(&exe);
                }
            }
            return ExitCode::from(2);
        }
    };
    logging.init(&config.log, &config.paths.data_dir);
    for warning in &config.warnings {
        tracing::warn!("{warning}");
    }
    // An update in progress decides first, before anything opens the database: the first start
    // of a new version runs as a trial, a failed one returns.
    let trial = match boot::guard(&config) {
        Boot::Run(trial) => trial,
        Boot::Relaunch(exe) => return kalzit::updates::platform::relaunch(&exe),
    };
    let Some(runtime) = runtime() else { return ExitCode::FAILURE };
    let outcome = runtime.block_on(kalzit::server::run(config, trial));
    // Every task and with it every handle on the data directory ends here, before another binary
    // starts on it.
    runtime.shutdown_timeout(Duration::from_secs(5));
    match outcome {
        Ok(Outcome::Stopped) => ExitCode::SUCCESS,
        Ok(Outcome::Handover(handover)) => boot::handover(&handover),
        Err(e) => {
            logging.fatal(&format!("{e:#}"));
            ExitCode::FAILURE
        }
    }
}

/// The configuration file `kalzit service ...` uses: `--config`, else
/// `%ProgramData%\Kalzit\kalzit.toml`.
#[cfg(windows)]
fn service_config(config: Option<PathBuf>) -> Option<PathBuf> {
    let path = config.or_else(|| kalzit::config::program_data_folder().map(|f| f.join("kalzit.toml")))?;
    std::path::absolute(path).ok()
}

#[cfg(windows)]
static SERVICE_CONFIG: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();

#[cfg(windows)]
fn serve_as_service() -> ExitCode {
    serve(SERVICE_CONFIG.get().cloned().flatten().as_deref(), Logging::Service)
}

#[cfg(windows)]
fn service(action: ServiceCommand, config: Option<PathBuf>) -> ExitCode {
    use kalzit::service;
    if let ServiceCommand::Run = action {
        let _ = SERVICE_CONFIG.set(config);
        return service::run(serve_as_service);
    }
    let Some(config) = service_config(config) else {
        eprintln!("kalzit: the ProgramData environment variable is not set; pass --config");
        return ExitCode::FAILURE;
    };
    let default_data_dir = kalzit::config::default_data_dir();
    // The installer's steps have no console: their errors go to the event log as well.
    let (result, quiet) = match action {
        ServiceCommand::Run => unreachable!("handled above"),
        ServiceCommand::Install { options, no_start } => {
            (options.settings(config, default_data_dir).and_then(|s| service::install(&s, !no_start)), false)
        }
        ServiceCommand::Uninstall { remove_data } => (service::uninstall(&config, remove_data), false),
        ServiceCommand::Configure { options, program } => {
            let result = options.settings(config, default_data_dir).and_then(|s| {
                let exe = match program.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
                    Some(p) if p.contains('"') => anyhow::bail!("--program must not contain a quote"),
                    Some(p) => PathBuf::from(p),
                    None => std::env::current_exe()?,
                };
                service::configure(&s, &exe).map(|lines| lines.join("\n"))
            });
            (result, true)
        }
        ServiceCommand::Cleanup { remove_data } => {
            let remove = matches!(remove_data.trim(), "1" | "yes" | "true");
            (service::cleanup(&config, remove).map(|lines| lines.join("\n")), true)
        }
    };
    match result {
        Ok(text) => {
            println!("{}", text.trim_end());
            ExitCode::SUCCESS
        }
        Err(e) => {
            if quiet {
                service::event_log_error(&format!("Kalzit installer step failed: {}", error_for_shared_log(&e)));
            }
            eprintln!("kalzit: {e:#}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(not(windows))]
fn service(_action: ServiceCommand, _config: Option<PathBuf>) -> ExitCode {
    eprintln!(
        "kalzit: `kalzit service` sets up the Windows service; on Linux, run Kalzit under systemd \
         (docs/ARCHITECTURE.md, \"Running as a service\")"
    );
    ExitCode::FAILURE
}

/// Prints a client command's answer, or its error with exit code 1.
fn finish(result: anyhow::Result<String>) -> ExitCode {
    match result {
        Ok(text) => {
            println!("{}", text.trim_end());
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("kalzit: {e:#}");
            ExitCode::FAILURE
        }
    }
}

fn provision(action: ProvisionCommand) -> ExitCode {
    use kalzit::provisioning::cli;
    let Some(runtime) = runtime() else { return ExitCode::FAILURE };
    match action {
        ProvisionCommand::Plan { dir, set, prune, exit_code, secrets, remote } => {
            let conn = cli::Connection { secret_dirs: secrets.secret_dirs, ..remote.connection() };
            match runtime.block_on(cli::plan(&dir, &conn, set.as_deref(), prune)) {
                Ok((text, changes)) => {
                    println!("{}", text.trim_end());
                    if exit_code && changes { ExitCode::from(2) } else { ExitCode::SUCCESS }
                }
                Err(e) => {
                    eprintln!("kalzit: {e:#}");
                    ExitCode::FAILURE
                }
            }
        }
        ProvisionCommand::Apply { dir, set, prune, secrets, remote } => {
            let conn = cli::Connection { secret_dirs: secrets.secret_dirs, ..remote.connection() };
            finish(runtime.block_on(cli::apply(&dir, &conn, set.as_deref(), prune)))
        }
        ProvisionCommand::Export { dir, set, remote } => {
            finish(runtime.block_on(cli::export(&dir, &remote.connection(), set.as_deref())))
        }
        ProvisionCommand::ImportGrafana(args) => import_grafana(&runtime, args),
    }
}

fn import(action: ImportCommand) -> ExitCode {
    let Some(runtime) = runtime() else { return ExitCode::FAILURE };
    let ImportCommand::Grafana(args) = action;
    import_grafana(&runtime, args)
}

fn import_grafana(runtime: &tokio::runtime::Runtime, args: GrafanaArgs) -> ExitCode {
    use kalzit::provisioning::cli;
    let GrafanaArgs { file, map, input, list_sources, folder_id, dry_run, replace, replace_version, remote } = args;
    finish(runtime.block_on(async {
        let job = cli::GrafanaImport {
            file,
            mapping: cli::parse_mapping(&map)?,
            inputs: cli::parse_inputs(&input)?,
            folder_id,
            dry_run,
            replace,
            replace_version,
            list_sources,
        };
        cli::import_grafana(&remote.connection(), job).await
    }))
}

fn runtime() -> Option<tokio::runtime::Runtime> {
    match tokio::runtime::Runtime::new() {
        Ok(r) => Some(r),
        Err(e) => {
            eprintln!("kalzit: cannot start the async runtime: {e}");
            None
        }
    }
}

fn init_logging(cfg: &LogConfig) {
    let filter = EnvFilter::try_new(&cfg.level).expect("log.level is checked in Config::validate");
    let builder = tracing_subscriber::fmt().with_env_filter(filter);
    if cfg.format == "json" {
        builder.json().init();
    } else {
        builder.init();
    }
}

/// Logging into `writer` (the service's log file in `log_dir`; `log_file_ok` is false when it
/// could not be opened), without terminal colors; errors (or with `log.event_log` warnings too,
/// or nothing) are also noted in the Windows event log.
#[cfg(windows)]
fn init_logging_to<W>(cfg: &LogConfig, log_dir: PathBuf, log_file_ok: bool, writer: W)
where
    W: for<'a> tracing_subscriber::fmt::MakeWriter<'a> + Send + Sync + 'static,
{
    use tracing_subscriber::layer::SubscriberExt;
    use tracing_subscriber::util::SubscriberInitExt;
    let filter = EnvFilter::try_new(&cfg.level).expect("log.level is checked in Config::validate");
    let builder = tracing_subscriber::fmt().with_env_filter(filter).with_ansi(false).with_writer(writer);
    let event_log = kalzit::service::EventLogLevel::from_config(&cfg.event_log)
        .map(|level| kalzit::service::EventLogLayer::new(level, log_dir, log_file_ok));
    if cfg.format == "json" {
        builder.json().finish().with(event_log).init();
    } else {
        builder.finish().with(event_log).init();
    }
}

/// The report renderer's geometry (krilla, through tiny-skia-path) calls `acosf` and `atan2f`. glibc
/// 2.43 gave both new symbol versions, so a binary linked on a current system would need glibc 2.43
/// and the packages could no longer be installed on Debian 13 and other systems with an older
/// glibc. The binary defines them itself, in pure Rust (the `libm` crate), so the glibc it needs
/// stays the one the rest of Kalzit needs (`deploy/linux/package.sh` reads it from the binary).
#[cfg(all(target_os = "linux", target_env = "gnu"))]
mod glibc_compat {
    #[unsafe(no_mangle)]
    pub extern "C" fn acosf(x: f32) -> f32 {
        libm::acosf(x)
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn atan2f(y: f32, x: f32) -> f32 {
        libm::atan2f(y, x)
    }
}

#[cfg(test)]
mod tests {
    use clap::CommandFactory;
    use kalzit::config::Config;

    use super::Cli;

    /// Every `KALZIT_*` variable of a command line argument, in every subcommand.
    fn variables(command: &clap::Command, out: &mut Vec<String>) {
        for arg in command.get_arguments() {
            if let Some(name) = arg.get_env() {
                out.push(name.to_string_lossy().into_owned());
            }
        }
        for sub in command.get_subcommands() {
            variables(sub, out);
        }
    }

    // The configuration refuses every `KALZIT_*` name it does not know, and every command loads
    // it first: a variable the command line reads must be one it knows (`kalzit db copy` with
    // `KALZIT_DB_COPY_TARGET` stopped with "unknown variable" before).
    #[test]
    fn the_configuration_accepts_every_variable_of_the_command_line() {
        let mut names = Vec::new();
        variables(&Cli::command(), &mut names);
        assert!(names.iter().any(|n| n == "KALZIT_DB_COPY_TARGET"), "{names:?}");
        for name in names {
            assert!(name.starts_with("KALZIT_"), "{name}");
            Config::from_sources("", [(name.clone(), "x".to_string())])
                .unwrap_or_else(|e| panic!("{name} is refused by the configuration: {e:#}"));
        }
    }
}
