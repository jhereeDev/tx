pub mod easy_setup;
pub mod build;
pub mod builds;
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
pub mod terminal_plan;
pub mod terminal_fresh;
pub mod terminal_usage;
pub mod challenge;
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
