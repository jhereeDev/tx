//! Which commit this program was built from. The build scripts set it, and refuse a source that differs from it.
#[used]
static STAMP: &str = match option_env!("TX_BUILD_STAMP") {
    Some(stamp) => stamp,
    None => "tx-commit:none",
};
/// The version, and the commit when it is known: two builds of one version can then be told apart.
pub fn label() -> String {
    describe(STAMP)
}
fn describe(stamp: &str) -> String {
    let version = env!("CARGO_PKG_VERSION");
    match stamp.strip_prefix("tx-commit:").filter(|c| c.len() >= 7 && c.bytes().all(|b| b.is_ascii_hexdigit())) {
        Some(commit) => format!("TX {version} · {}", &commit[..7]),
        None => format!("TX {version} · not a release build"),
    }
}
#[cfg(test)]
mod tests {
    #[test]
    fn only_a_real_commit_is_shown_as_one() {
        assert!(super::describe("tx-commit:7eb949e0c27e4cbee4751340c338dd04a341c822").ends_with(" · 7eb949e"));
        for other in ["tx-commit:none", "tx-commit:7eb949e+changes", "", "7eb949e0c27e"] {
            assert!(super::describe(other).ends_with("not a release build"), "{other}");
        }
    }
}
