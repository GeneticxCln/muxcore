//! Pure helpers for the systemd user units the desktop shell depends on.
//!
//! This module deliberately has no dependencies beyond `std` so the unit parsing,
//! stale-unit repair and failure-message logic can be tested without linking the
//! Tauri/WebKitGTK stack (`cargo test` also picks the tests up):
//!
//! ```sh
//! rustc --test src/systemd.rs -o /tmp/muxcore-systemd-tests && /tmp/muxcore-systemd-tests
//! ```

/// The unit the Control Center starts, waits for, and restarts.
pub const ADDON_UNIT: &str = "stremio-doc-addon.service";

/// Every unit rendered by `npm run services:install`; all of them embed the
/// project root and node binary, so moving the checkout stales all of them.
pub const MANAGED_UNITS: &[&str] = &[
    "stremio-doc-addon.service",
    "stremio-doc-health.service",
    "stremio-doc-vod-refresh.service",
    "stremio-doc-proxy.service",
    "stremio-doc-tunnel.service",
];

fn unquote(value: &str) -> String {
    value.trim().trim_matches('"').to_string()
}

/// Reads `Environment="PORT=…"` from a rendered unit, so the desktop app probes
/// the same port the installed service listens on.
pub fn port_from_unit_text(text: &str) -> Option<u16> {
    for line in text.lines() {
        let Some(raw) = line.trim().strip_prefix("Environment=") else {
            continue;
        };
        for token in raw.split_whitespace() {
            let token = unquote(token);
            if let Some(value) = token.strip_prefix("PORT=") {
                if let Ok(port) = unquote(value).parse::<u16>() {
                    if port >= 1 {
                        return Some(port);
                    }
                }
            }
        }
    }
    None
}

/// The `WorkingDirectory=` value of a unit, if any.
pub fn working_directory(text: &str) -> Option<String> {
    text.lines()
        .find_map(|line| line.trim().strip_prefix("WorkingDirectory="))
        .map(unquote)
        .filter(|value| !value.is_empty())
}

/// The executable of the `ExecStart=` line, handling systemd's quoting.
pub fn exec_start_command(text: &str) -> Option<String> {
    let raw = text
        .lines()
        .find_map(|line| line.trim().strip_prefix("ExecStart="))?
        .trim();
    if raw.is_empty() {
        return None;
    }
    if let Some(rest) = raw.strip_prefix('"') {
        let end = rest.find('"')?;
        return Some(rest[..end].to_string());
    }
    raw.split_whitespace().next().map(str::to_string)
}

/// Everything after the executable on an `ExecStart=` line (leading space kept).
fn trailing_args(rest: &str) -> String {
    let rest = rest.trim();
    if let Some(after) = rest.strip_prefix('"') {
        return match after.find('"') {
            Some(end) => after[end + 1..].to_string(),
            None => String::new(),
        };
    }
    match rest.find(char::is_whitespace) {
        Some(index) => rest[index..].to_string(),
        None => String::new(),
    }
}

/// Why a rendered unit cannot launch. A unit whose project root moved (or whose
/// node shim was deleted) produces these instead of a healthy start.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UnitProblem {
    MissingWorkingDirectory,
    WorkingDirectoryGone(String),
    MissingExecStart,
    ExecutableGone(String),
    NotAProjectDirectory(String),
}

/// Checks a unit's declared paths. Filesystem facts are passed in so the decision
/// is pure and testable (see `repair_stale_units` in `lib.rs` for the fs wiring).
pub fn unit_problems(
    working_directory: Option<&str>,
    executable: Option<&str>,
    working_directory_exists: bool,
    executable_exists: bool,
    project_entry_exists: bool,
) -> Vec<UnitProblem> {
    let mut problems = Vec::new();
    match working_directory {
        None => problems.push(UnitProblem::MissingWorkingDirectory),
        Some(dir) if !working_directory_exists => {
            problems.push(UnitProblem::WorkingDirectoryGone(dir.to_string()));
        }
        Some(dir) if !project_entry_exists => {
            problems.push(UnitProblem::NotAProjectDirectory(dir.to_string()));
        }
        Some(_) => {}
    }
    match executable {
        None => problems.push(UnitProblem::MissingExecStart),
        Some(program) if !executable_exists => {
            problems.push(UnitProblem::ExecutableGone(program.to_string()));
        }
        Some(_) => {}
    }
    problems
}

/// Rewrites a stale unit to run from `working_dir` with `node_bin`, preserving
/// every other directive (ports, environment, restart policy, aliases).
pub fn rewrite_unit_paths(text: &str, working_dir: &str, node_bin: Option<&str>) -> String {
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    let mut saw_working_directory = false;
    let mut saw_exec_start = false;

    for line in lines.iter_mut() {
        // Copy the prefix so the borrow does not overlap the assignment below.
        let trimmed = line.trim_start().to_string();
        if trimmed.starts_with("WorkingDirectory=") {
            saw_working_directory = true;
            *line = format!("WorkingDirectory={}", working_dir);
        } else if let Some(rest) = trimmed.strip_prefix("ExecStart=") {
            saw_exec_start = true;
            if let Some(node) = node_bin {
                *line = format!("ExecStart=\"{}\"{}", node, trailing_args(rest));
            }
        }
    }

    if !saw_working_directory || !saw_exec_start {
        let insert_at = lines
            .iter()
            .position(|line| line.trim() == "[Service]")
            .map(|index| index + 1)
            .unwrap_or(lines.len());
        if !saw_exec_start {
            let node = node_bin.unwrap_or("node");
            lines.insert(insert_at, format!("ExecStart=\"{}\" src/index.js", node));
        }
        if !saw_working_directory {
            lines.insert(insert_at, format!("WorkingDirectory={}", working_dir));
        }
    }

    let mut out = lines.join("\n");
    out.push('\n');
    out
}

/// Picks the most useful line out of `journalctl --user -o cat` output.
pub fn diagnostic_line(journal: &str) -> Option<String> {
    // Cause lines beat status lines: systemd emits `status=200/CHDIR` after the
    // message that actually explains the failure.
    const CAUSES: &[&str] = &[
        "Failed at step",
        "Changing to the requested",
        "No such file or directory",
        "Cannot find module",
        "EADDRINUSE",
        "address already in use",
        "exec format error",
        "Permission denied",
    ];
    const STATUS: &[&str] = &["status=200/CHDIR", "start request repeated too quickly"];

    for needles in [CAUSES, STATUS] {
        if let Some(line) = journal
            .lines()
            .rev()
            .map(str::trim)
            .find(|line| !line.is_empty() && needles.iter().any(|needle| line.contains(needle)))
        {
            return Some(line.to_string());
        }
    }
    None
}

fn show_fields(show_output: &str) -> Vec<(String, String)> {
    show_output
        .lines()
        .filter_map(|line| {
            let (key, value) = line.split_once('=')?;
            Some((key.trim().to_string(), value.trim().to_string()))
        })
        .collect()
}

fn field<'a>(fields: &'a [(String, String)], key: &str) -> &'a str {
    fields
        .iter()
        .find(|(name, _)| name == key)
        .map(|(_, value)| value.as_str())
        .unwrap_or("")
}

/// Turns `systemctl --user show` output plus journal output into one readable
/// sentence. Returns `None` when the unit is healthy, so the caller can keep the
/// plain timeout message.
pub fn describe_service_failure(
    show_output: &str,
    journal: &str,
    unit: &str,
) -> Option<String> {
    let fields = show_fields(show_output);
    let active = field(&fields, "ActiveState");
    let sub_state = field(&fields, "SubState");
    let result = field(&fields, "Result");
    let exit_status = field(&fields, "ExecMainStatus");
    let exit_code = field(&fields, "ExecMainCode");

    let failed = matches!(
        result,
        "exit-code" | "signal" | "timeout" | "core-dump" | "resources" | "start-limit-hit"
    ) || active == "failed"
        || sub_state == "failed";
    if !failed {
        return None;
    }

    let mut summary = format!(
        "{} is {}",
        unit,
        if active.is_empty() { "not running" } else { active }
    );
    if !result.is_empty() {
        summary.push_str(&format!(" (result {}, state {}", result, if sub_state.is_empty() { "unknown" } else { sub_state }));
        if !exit_status.is_empty() && exit_status != "0" {
            summary.push_str(&format!(", exit status {}", exit_status));
        }
        if !exit_code.is_empty() {
            summary.push_str(&format!(", code {}", exit_code));
        }
        summary.push(')');
    }

    match diagnostic_line(journal) {
        Some(line) => Some(format!("{} — {}", summary, line)),
        None => Some(summary),
    }
}

/// Message shown when the unit was started successfully but never bound the port.
pub fn timeout_error(port: u16, unit: &str, detail: Option<String>) -> String {
    match detail {
        Some(detail) => format!(
            "Server did not start listening on 127.0.0.1:{} within 12s — {}",
            port, detail
        ),
        None => format!(
            "Server did not start listening on 127.0.0.1:{} within 12s. The unit started but is not serving yet; run `systemctl --user status {}` for details.",
            port, unit
        ),
    }
}

/// Message shown when `systemctl --user start/restart` itself failed.
pub fn start_error(port: u16, unit: &str, stderr: &str, detail: Option<String>) -> String {
    let mut message = if stderr.trim().is_empty() {
        format!("systemctl --user start {} failed", unit)
    } else {
        format!("systemctl --user start {} failed: {}", unit, stderr.trim())
    };
    if let Some(detail) = detail {
        message.push_str(&format!(" — {}", detail));
    } else {
        message.push_str(&format!(
            " (server is not listening on 127.0.0.1:{})",
            port
        ));
    }
    message
}

/// Message shown when the boot splash "Retry Connection" restart fails.
pub fn restart_error(port: u16, detail: Option<String>) -> String {
    match detail {
        Some(detail) => format!(
            "Server is still not listening on 127.0.0.1:{} after restart — {}",
            port, detail
        ),
        None => format!(
            "Server is still not listening on 127.0.0.1:{} after restart",
            port
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A unit rendered by an older installer after the checkout was renamed: the
    /// project root no longer exists and the node shim was removed.
    const STALE_UNIT: &str = "[Unit]\n\
Description=Stremio Doc M3U IPTV addon\n\
\n\
[Service]\n\
Type=simple\n\
WorkingDirectory=/home/quinton/Projects/m3u op\n\
ExecStart=/home/quinton/.local/bin/doc-iptv-node src/index.js\n\
Environment=\"PORT=7000\"\n\
Environment=\"MIN_LIVE_HEIGHT=720\"\n\
Restart=on-failure\n\
RestartSec=5\n\
\n\
[Install]\n\
WantedBy=default.target\n";

    const HEALTHY_UNIT: &str = "[Service]\n\
WorkingDirectory=/home/quinton/Projects/MuxCore\n\
ExecStart=\"/usr/bin/node\" src/index.js\n\
Environment=\"PORT=7010\"\n";

    #[test]
    fn parses_port_from_quoted_environment() {
        assert_eq!(port_from_unit_text(STALE_UNIT), Some(7000));
        assert_eq!(port_from_unit_text(HEALTHY_UNIT), Some(7010));
        assert_eq!(port_from_unit_text("[Service]\nExecStart=/usr/bin/node\n"), None);
    }

    #[test]
    fn parses_quoted_and_unquoted_exec_and_working_directory() {
        assert_eq!(
            exec_start_command(STALE_UNIT).as_deref(),
            Some("/home/quinton/.local/bin/doc-iptv-node")
        );
        assert_eq!(
            exec_start_command(HEALTHY_UNIT).as_deref(),
            Some("/usr/bin/node")
        );
        assert_eq!(
            working_directory(STALE_UNIT).as_deref(),
            Some("/home/quinton/Projects/m3u op")
        );
    }

    #[test]
    fn detects_moved_project_and_deleted_node_shim() {
        let cwd = working_directory(STALE_UNIT);
        let program = exec_start_command(STALE_UNIT);
        let problems = unit_problems(cwd.as_deref(), program.as_deref(), false, false, false);
        assert_eq!(
            problems,
            vec![
                UnitProblem::WorkingDirectoryGone("/home/quinton/Projects/m3u op".into()),
                UnitProblem::ExecutableGone("/home/quinton/.local/bin/doc-iptv-node".into()),
            ]
        );
    }

    #[test]
    fn leaves_a_healthy_unit_untouched() {
        let cwd = working_directory(HEALTHY_UNIT);
        let program = exec_start_command(HEALTHY_UNIT);
        assert!(unit_problems(cwd.as_deref(), program.as_deref(), true, true, true).is_empty());
    }

    #[test]
    fn flags_a_directory_that_is_not_the_project() {
        let problems = unit_problems(
            Some("/home/quinton/Projects/other"),
            Some("/usr/bin/node"),
            true,
            true,
            false,
        );
        assert_eq!(
            problems,
            vec![UnitProblem::NotAProjectDirectory(
                "/home/quinton/Projects/other".into()
            )]
        );
    }

    #[test]
    fn rewrites_stale_paths_and_preserves_other_directives() {
        let fixed = rewrite_unit_paths(
            STALE_UNIT,
            "/home/quinton/Projects/MuxCore",
            Some("/usr/bin/node"),
        );
        assert!(fixed.contains("WorkingDirectory=/home/quinton/Projects/MuxCore"));
        assert!(fixed.contains("ExecStart=\"/usr/bin/node\" src/index.js"));
        assert!(fixed.contains("Environment=\"PORT=7000\""));
        assert!(fixed.contains("Restart=on-failure"));
        assert!(!fixed.contains("m3u op"));
        assert!(!fixed.contains("doc-iptv-node"));

        let cwd = working_directory(&fixed);
        let program = exec_start_command(&fixed);
        assert!(unit_problems(cwd.as_deref(), program.as_deref(), true, true, true).is_empty());
    }

    #[test]
    fn inserts_missing_paths_after_service_section() {
        let fixed = rewrite_unit_paths(
            "[Unit]\nDescription=x\n\n[Service]\nType=simple\n",
            "/opt/muxcore",
            Some("/usr/bin/node"),
        );
        assert!(fixed.contains("WorkingDirectory=/opt/muxcore"));
        assert!(fixed.contains("ExecStart=\"/usr/bin/node\" src/index.js"));
        let service = fixed.find("[Service]").unwrap();
        assert!(fixed.find("WorkingDirectory=/opt/muxcore").unwrap() > service);
    }

    #[test]
    fn healthy_unit_failure_description_is_none() {
        let show = "ActiveState=active\nSubState=running\nResult=success\nExecMainStatus=0\nExecMainCode=0\n";
        assert_eq!(describe_service_failure(show, "", ADDON_UNIT), None);
    }

    #[test]
    fn failure_description_includes_chdir_cause_instead_of_generic_timeout() {
        let show = "ActiveState=failed\nSubState=failed\nResult=exit-code\nExecMainStatus=200\nExecMainCode=exited\n";
        let journal = "Started MuxCore addon server.\n\
Changing to the requested working directory failed: No such file or directory\n\
Failed at step CHDIR spawning /home/quinton/.local/bin/doc-iptv-node: No such file or directory\n\
Main process exited, code=exited, status=200/CHDIR\n";
        let detail = describe_service_failure(show, journal, ADDON_UNIT).expect("failure detail");

        assert!(detail.contains(ADDON_UNIT));
        assert!(detail.contains("exit-code"));
        assert!(detail.contains("exit status 200"));
        assert!(detail.contains("Failed at step CHDIR"));

        let message = timeout_error(7000, ADDON_UNIT, Some(detail));
        assert!(message.contains("within 12s"));
        assert!(message.contains("CHDIR"), "splash text must name the real cause");
        assert!(!message.ends_with("within 12s"));
    }

    #[test]
    fn timeout_without_diagnostics_still_suggests_status_command() {
        let message = timeout_error(7000, ADDON_UNIT, None);
        assert!(message.contains("within 12s"));
        assert!(message.contains("systemctl --user status stremio-doc-addon.service"));
    }

    #[test]
    fn start_command_failure_keeps_stderr_and_service_state() {
        let message = start_error(
            7000,
            ADDON_UNIT,
            "Failed to connect to bus: No medium found",
            None,
        );
        assert!(message.contains("Failed to connect to bus"));
        assert!(message.contains("127.0.0.1:7000"));

        let with_detail = start_error(7000, ADDON_UNIT, "", Some("exit-code".into()));
        assert!(with_detail.contains("systemctl --user start"));
        assert!(with_detail.contains("exit-code"));
    }

    #[test]
    fn restart_failure_message_includes_detail_when_available() {
        assert_eq!(
            restart_error(7000, None),
            "Server is still not listening on 127.0.0.1:7000 after restart"
        );
        assert!(restart_error(7000, Some("address already in use".into()))
            .contains("address already in use"));
    }

    #[test]
    fn diagnostic_line_prefers_the_actionable_journal_entry() {
        let journal = "something generic\n\
Main process exited, code=exited, status=200/CHDIR\n\
another generic line\n";
        assert_eq!(
            diagnostic_line(journal).as_deref(),
            Some("Main process exited, code=exited, status=200/CHDIR")
        );
        assert_eq!(diagnostic_line("only info lines\n"), None);
    }
}
