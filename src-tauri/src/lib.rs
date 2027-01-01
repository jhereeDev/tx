pub mod account_homes;
pub mod easy_setup;
#[cfg(test)]
mod upgrade;
pub mod build;
pub mod builds;
pub mod pull_requests;
pub mod language;
pub mod editing;
pub mod platform;
pub mod services;
pub mod snapshots;
pub mod settings;
pub mod terminal;
pub mod workspace;
pub mod wsl;
pub mod windows;

pub mod agent_process;
pub mod agent_accounts;
pub mod agent_workspace;
pub mod agent_cli;
pub mod agent_api;
pub mod agent_engine;
pub mod agent_runtime;

#[cfg(test)]
mod agent_terminal_tests;

pub mod terminal_bridge;
pub mod terminal_chat;
pub mod terminal_conversation;
pub mod terminal_live;
pub mod terminal_talk;
pub mod asks;
pub mod awake;
pub mod terminal_board;
pub mod file_guard;
pub mod terminal_control;
pub mod terminal_plan;
pub mod terminal_fresh;
pub mod terminal_usage;
pub mod search_all;
pub mod live_speech;
pub mod challenge;
pub mod task_capture;
pub mod task_records;
pub mod task_runner;
pub mod task_text;
pub mod task_log;
pub mod task_project;
pub mod images;
pub mod project;
pub mod secrets;
pub mod library;
pub mod local_ai;
pub mod remote_access;
pub mod copies;

pub mod autostart;

pub mod grok_read;

pub mod machines;
pub mod machines_store;
pub mod machines_net;
pub mod machines_transport;
pub mod updates;
pub mod git_control;
pub mod shared_setup;
pub mod usage_history;

pub mod prompt_undo;
pub mod usage_cost;

#[cfg(feature="link")]
pub mod machines_link;

pub mod display_recovery;
