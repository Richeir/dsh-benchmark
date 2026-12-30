//! Built-in Model Context Protocol (MCP) server for `dsh-benchmark`.
//!
//! Zero external HTTP/MCP dependencies: uses `std::net` for the Streamable HTTP
//! transport and newline-delimited JSON-RPC 2.0 over stdio for CLI/proxy use.

pub mod discovery;
pub mod host;
pub mod http;
pub mod protocol;
pub mod stdio;
pub mod tools;

/// Embedded companion Agent Skill (`skills/dsh-benchmark/SKILL.md`).
pub const SKILL_MARKDOWN: &str = include_str!("../../../skills/dsh-benchmark/SKILL.md");
