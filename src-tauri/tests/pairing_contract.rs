//! Fixture comes through the production serializer; the window must also consume these same bytes.
use lean_ide::machines::pairing_response;
use serde_json::{json, Value};

#[test]
fn pairing_response_fixture_matches_production_serializer() {
    let actual = pairing_response("fixture-ticket", &json!({"id":"fixture-host","name":"Fixture PC"}), "402917");
    if let Some(path) = std::env::var_os("TX_PAIRING_FIXTURE_OUT") {
        std::fs::write(path, serde_json::to_string_pretty(&actual).unwrap()+"\n").unwrap();
    }
    let fixture: Value = serde_json::from_str(include_str!("../../tests/fixtures/task-records/pairing-response.json")).unwrap();
    assert_eq!(actual, fixture, "Regenerate fixture through this test before changing the window contract");
    assert!(actual.get("digits").is_some());
    assert!(actual.get("confirmation").is_none());
}
