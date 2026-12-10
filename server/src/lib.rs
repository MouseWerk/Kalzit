//! Kalzit server: a self-hosted platform for visualizing and analyzing data.

// The build script's date and commit checks, tested here (build scripts have no tests of their own).
#[cfg(test)]
#[path = "../build_info.rs"]
mod build_info;

pub mod acme;
pub mod ai;
pub mod alerting;
pub mod analysis;
pub mod app;
pub mod appearance;
pub mod audit;
pub mod auth;
pub mod authz;
pub mod backups;
pub mod base_path;
pub mod clock;
pub mod cluster;
pub mod collation;
pub mod config;
pub mod cors;
pub mod dashboards;
pub mod data_dir;
pub mod datasources;
pub mod db;
pub mod db_copy;
pub mod error;
pub mod explorations;
pub mod extract;
pub mod folders;
pub mod graph_hold;
pub mod http;
pub mod http_limits;
pub mod live;
pub mod locks;
pub mod mail;
pub mod map;
pub mod metrics;
pub mod net;
pub mod network;
pub mod orgs;
pub mod outbound;
pub mod panic_log;
pub mod pg_location;
pub mod plugins;
pub mod provisioning;
pub mod reports;
pub mod routes;
pub mod saved_analyses;
pub mod scim;
pub mod secrets;
pub mod server;
pub mod service;
pub mod settings;
pub mod shapes;
pub mod sharing;
pub mod sso;
pub mod text;
pub mod tls;
pub mod updates;
pub mod usage;
pub mod web;
