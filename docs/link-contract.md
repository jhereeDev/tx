# TX Link contract v1

The main-window Machines API uses a common coordinator for grants, pairing decisions, delivery and cancellation across its own-network and Link transports. See [machines.rs](../src-tauri/src/machines.rs) and [machines_link.rs](../src-tauri/src/machines_link.rs).

## Window IPC

Keep the main-window-only `machines` command and its `{ok:true,value}` / `{ok:false,error:{code,message}}` envelope. Existing actions and events continue. Additional actions:

| Request | Value |
| --- | --- |
| `{action:"link_on"}` | Overview; explicit click after the disclosure below. Claims the existing single sharing-window lease. Starts iroh only now. No automatic restore in v1. |
| `{action:"link_off"}` | Overview; closes iroh connections, invalidates pending input, retains pairing metadata. Own-network transport remains available if it was on. |
| `{action:"link_code"}` | `{code,expires_in:120,address}`; code is a self-contained `txlink1:` invitation to scan or paste/type, not the six comparison digits. Replaces the existing pending invitation. |
| `{action:"link_pair",code,name}` | Existing `{ticket,host,digits}`; exactly six comparison digits, also shown on host's existing pending card. No credentials reach JS. Requires link_on first. |

Existing pair_poll, pair_decide, list, session, chat, prompt, answer, stop, revoke and forget choose the saved transport in Rust; no client-supplied authority override. For an iroh pending ticket/persisted peer the iroh endpoint must be enabled. `pair_decide` is still the host's explicit click after comparing the digits; `allow:false` refuses. A mismatched/malformed digits response cannot complete pairing. The connecting PC displays the digits and waits; no second approval form is added. Existing host_off shuts down all sharing. Pairing is directional as today; no implicit reverse grant.

Overview adds `link:{enabled:boolean,state:"off"|"ready",address:string|null,disclosure:string,relays:string[]}`. Peer rows add `road:"ownNetwork"|"link"`, `connection:"direct"|"relay"|"unknown"`; render connection direct as **Direct**, relay as **Through a relay**, unknown as **Not connected**. Read the currently selected iroh path, never infer Direct from merely having an IP candidate. Existing address is opaque to JS. Refresh on machines-changed and existing bounded polling; no new all-session polling. An off link view must not create an endpoint, resolve an address or contact a relay.

Examples:

```json
{"ok":true,"value":{"link":{"enabled":false,"state":"off","address":null,"disclosure":"When you turn this on, public relay servers can see your internet address, device connection ID and connection times and traffic size. They cannot read the encrypted content. Your DNS service sees the relay-name lookups. Your other PC can see your address. Turn this off to disconnect.","relays":[]}}}
```

```json
{"ok":true,"value":{"ticket":"example-ticket","host":{"id":"example-pc","name":"Studio PC"},"digits":"482731"}}
```

```json
{"ok":true,"value":{"state":"uncertain","why":"Connection ended without a confirmed outcome."}}
```

## One authority, two transports

Iroh transports bounded JSON into the same machines::Coordinator. The existing pairing store, grants, project ownership, session incarnation, generation/cancellation tokens and command receipts remain the sole authority. Endpoint identity by itself never grants project access. Bind an iroh pairing to the authenticated endpoint ID as well as the existing independent credential. A removed grant refuses subsequent requests and invalidates queued writes immediately, even on an already-open connection. Closing/revoking does not recall bytes already delivered or stop the host's local AI.

Existing Tailscale behavior and its network/owner checks stay intact. Link has a separate transport discriminator in the same records; it never fabricates Tailscale membership. Legacy stored records deserialize with defaults. No automatic conversion of an old own-network grant into a link grant. The same host lease covers both transports; another window cannot host a second authority. Link enable/disable never edits Tailscale configuration. Both transports may be enabled in the owning window; a permission removal applies to the corresponding peer in the common store.

## Wire v1 and bounds

ALPN `tx-machines/1`; UTF-8 JSON, one message per finished QUIC bidirectional stream. First exchange is a fresh server-generated connection challenge; the client returns it on that connection before any pairing/application request. Reject early-data application streams. This is a freshness gate over iroh's established TLS, not new cryptography. The normal client does not use early-data connection APIs. No application effect occurs before the gate. Incoming unfinished handshake: 2 seconds; challenge: 5 seconds; request read: 5 seconds; full request/reply: 45 seconds. Up to 16 incoming connections and 16 cached outgoing connections, at most 16 outgoing requests, one application request at a time per connection; bounded global admission and pairing tries (existing invitation: 5 attempts, 120 seconds, single use). Request maximum 64 KiB; response maximum 1 MiB; invitation/address maximum 4 KiB. No logs of codes, credentials or bodies.

After the gate, request `{v:1,key:string,body:ExistingMachinesRequest}`; response is the existing machines envelope. Only pair_request and pair_poll are accepted before an existing grant; no unauthenticated hello/project list. All writes preserve the exact request_id. A transport disconnect never retries a command automatically. Reconnect reads/status may use the original IDs; pending/uncertain writes remain uncertain. Existing receipts recognize completed operations without delivering again; unknown older boot/epoch cannot be new work. No migration or duplicate AI launch.

## Connectivity, disclosure and persistence

Pin iroh =1.7.0. One Rust function configures the free number 0 public relay list and the matching invitation allowlist. Use Minimal preset with explicit relay configuration; no public DNS/DHT endpoint publishing or address discovery. Invitation contains the endpoint public ID, allowed relay hint and bounded direct addresses. Relay/DNS resolution of relay names and connectivity checks reveal addressing/time information; encrypted application contents remain between endpoints. Free relays have no availability promise. Own relay is a later configuration change, not a paid dependency now.

Generate the endpoint secret only on first explicit enable. Protect persisted Windows key bytes through existing DPAPI helper; Unix credentials remain memory-only consistent with current Machines behavior. No key text in window state, URLs, logs or tests. Off closes endpoint and connections; a disabled installation makes no background network calls. QR generation is window-only from the exact invitation string (no external QR service). Short manually entered six-digit discovery would require a separate rendezvous service and is not supplied by this protocol.

## Phone compatibility

Future native phone client needs iroh 1.7-compatible endpoint/ALPN and versioned frames, safe platform key storage, bounded challenge exchange, invitation decoding, pairing digit comparison, persistent device credential, grant-aware UI and exact request-ID/uncertain-outcome handling. The existing browser phone page cannot open QUIC/iroh directly and stays on its current transport; this release does not expose a new public HTTP endpoint. No provider login or account credentials are transferred.

## Phone handshake and address codec

Each arrow is one finished bidirectional stream:

```text
{"v":1,"action":"ready"} -> {"v":1,"challenge":"<64-character connection nonce>"}
{"v":1,"challenge":"<same nonce>"} -> {"v":1,"ready":true}
{"v":1,"key":"<private paired credential>","body":{...}} -> existing machines envelope
```

The invitation wrapper is versioned JSON encoded with unpadded URL-safe base64 after txlink1:. Its fields are v, address, code, expires. Address is iroh: followed by unpadded URL-safe base64 of iroh 1.7.0's EndpointAddr JSON. Phone bindings must use that codec/version or an explicitly versioned migration. The fresh connection challenge is not the six-digit user comparison.

## Lifecycle, persistence and limits

Connection setup can try configured relays before an application frame is sent; commands never retry automatically. Forget closes outgoing connections; Revoke closes incoming connections and invalidates queued writes. Shutdown closes the endpoint. A cancelled enable cannot reopen sharing. Public-resolver fallback and router port mapping are disabled.

The accept loop allows at most four unpaired connections after transport setup and requires a live invitation. Submitting its single-use code restricts pending comparison/polling to that endpoint for the invitation lifetime. Paired endpoints still require the coordinator's grants.

On Windows, the protected endpoint key is flushed to a unique same-folder temporary file and renamed under the host lease. Unreadable or invalid existing keys are preserved and return `link_key_damaged`. Recovery is manual: close TX and restore `machines-v1/link-key` in application data from backup, or move the damaged file aside and pair again. A replacement key changes endpoint identity; TX never silently resets it.

- Old own-network pairs do not automatically become Link pairs; switching requires removing and pairing that directional device again.
- Link runs in one Machines-owning window. Other windows cannot enable competing endpoints with the same installation key; forwarding their Link clients through the owner is not implemented.
- Local process tests are not proof of operation between two real PCs. Two real PCs, power-loss durability and the UI key-recovery workflow remain unverified.
- The page for a phone's browser is part of this release. A separate phone app comes later. Protocol compatibility is not a promise of a phone app.

## Stop current work and short titles (additive, TX 2)

| Request / response | Fields and meaning |
|---|---|
| Peer action `stop` | `{action:"stop", session_id, request_id}`. As for prompt/answer, request_id starts with the current request_epoch plus `:` and a new unique suffix. PC IPC also supplies peer_id; the authenticated link body uses session_id and request_id. No text, screen or key is needed. |
| Stop outcome | `{state:"sent"}` means Escape/interrupt was delivered, not that the AI has finished stopping. `{state:"refused",why}` means no interrupt was delivered. `{state:"uncertain",why}` means delivery is not known. |
| AI in `list` and `session` | Additive `title:string`, at most 80 Unicode characters, empty when unavailable. It is TX's AI-list task title, not terminal/file contents. Older publishers may omit it. |

Stop uses the existing paired-device control grant, current session incarnation, five-second fresh publication, request epoch, bounded receipt store, 40-second pending lifetime, cancellation and one-window host claim. View-only access is insufficient. It is refused unless the AI is working, and the window checks permission/lifetime again before calling the existing interrupt helper. That helper rechecks working state immediately before writing Escape. It never closes the AI or terminal and never submits a new prompt.

A retry uses the SAME request_id and body to read the existing outcome, not a new interrupt. This includes Stop refused because the AI was idle: the refusal is kept so that a retry cannot interrupt later work. Receipt expiry and host restart retain the same existing semantics as prompt/answer. If the connection ends without acknowledgement, inspect the AI; never automatically make another Stop ID.

The peer session screen shows Stop only for a working AI with control access; it is disabled while an action is pending or unresolved. It uses the existing uncertainty/retry controls. Existing prompt, answer, own-network and link routes retain their fields. No new authority, transport, port or credential is added.

See [Machines window tests](../tests/machines.spec.ts) for mocked UI coverage and the Rust modules for functional transport tests. Live AI interruption is not established by a successful delivery receipt.


## Rich conversation reads (additive, phone companion)

The original `chat` action is unchanged. `list.capabilities` now includes `rich:true` in addition to `start:false`. Rich reads use the same paired-device grants and current published session on both the own-network and link transports. The coordinator checks authorization before reading and again afterwards, including removal, sharing, current session, transport identity and a control-to-view downgrade. Responses from a read that lost authority are discarded.

| Action | Request | Response |
|---|---|---|
| `conversation` | `{action:"conversation",session_id,seen}`; first `seen` is `""` | `{rev,more,unchanged,detail_hidden,messages,about?}` |
| `step` | `{action:"step",session_id,key}` | `{key,kind,label,state,detail,file?,added?,removed?}` |
| `picture` | `{action:"picture",session_id,key,part}` | `{mime,size,parts,data}` |

Every request through the desktop `machines` IPC also supplies the saved `peer_id`; authenticated transport requests do not need that routing field. Responses retain the normal `{ok:true,value}` / `{ok:false,error:{code,message}}` envelope. Read actions do not type or execute anything and do not need request receipts. Unknown/expired item keys or unavailable transcript formats return `unavailable`; a missing control grant returns `denied`.

A message is `{key,who,text,at?,steps,pictures}`. `who` is the existing `you`, `ai`, `other` or `steps` value. Text keeps Markdown. Every step has an opaque conversation-scoped key, kind, label and state, with optional project-relative file/added/removed. Every picture has an opaque key, MIME and optional name. The arrays are present even when empty. Model/effort/mode are included in optional `about` when recorded. Thinking, helper conversations and hidden notes stay excluded by the existing reader.

`messages` are chronological for display. When limiting, the oldest messages are dropped first so the newest survive; `more:true` says older material was omitted, not that a page-fetch API exists. The encoded conversation value stays below 700 KiB, with envelope headroom. The reader also retains at most 100 messages, 100 steps per group, 512 KiB of compact text/cards and 2 MiB of extra command/diff detail per cached conversation; extra detail beyond that budget expires oldest first without removing desktop messages, and its step says "The output is too old to show here." Each message exposes at most its newest 64 picture descriptors. `seen` equal to the current revision returns `unchanged:true` and an empty message array. Keep the prior display only in that case. The revision includes access level: losing control cannot leave privileged content behind through an unchanged response.

View grants receive text, labels, states and relative file/count metadata, with `detail_hidden:true`, no step detail and empty picture arrays. `step` and `picture` are refused for view grants. Control grants can fetch them lazily. Do not attempt those calls for view-only cards.

A step response is smaller than 64 KiB encoded. Commands retain up to 32 KiB of command text and a 30 KiB output tail; if JSON escaping would exceed the wire limit, a visible `[trimmed]` marker separates the retained beginning and tail. Edit details use recorded old/new snippets or supplied unified diffs. Codex `apply_patch` returns that file's recorded patch; it does not invent original line numbers. No working file is read to manufacture a diff, and arbitrary MCP result objects/private notes are not exposed as output. Compact conversation cards omit detail even for control, so fetch it only when opened.

Pictures use ZERO-based `part`. Each raw chunk is at most 360 KiB, so its base64 `data` is at most 480 KiB. `size` is the total RAW image byte count (maximum 10 MiB); `parts` is the count of chunks. Only PNG/JPEG/GIF/WebP recognized from their bytes are accepted. Keys must belong to this conversation's retained pictures. Project files are admitted by the existing opened-handle checks, and exact content is checked again when fetched; a changed image is not silently substituted. Out-of-range parts are refused. The client joins decoded chunks in index order.

Text fields reuse prompt_undo's existing known-secret detector before masking and limiting. A detected key/password hides its line, preserving surrounding lines; if only the combined text matches, the whole field is hidden. Structured file references remain relative to the project; in prose, labels and details only known project prefixes become `.`, so URLs, commands and slash-prefixed text remain intact. This is known-pattern detection, not a guarantee to recognize every secret or secret visible inside an image; TX does not perform OCR. Images are available only to a device explicitly granted control.

Current transcript support is Claude, Codex and partial Grok. Grok requires its exact session id, account home, matching session metadata/workspace and a unique exported main-session transcript. Missing or ambiguous binding returns `unavailable`. Grok steps use the additive neutral state `recorded`, never `done` or `failed`; detail has the recorded command or changed snippets followed by "Grok does not keep the output. Look at the terminal." No tool output or completion is inferred. The phone should keep unknown states neutral and retain its terminal fallback. Native projects use the local reader; WSL projects use the new internal `terminal_rich_remote` helper method with the same projection and ownership check. An old helper cannot answer this new method.

For the running terminal, continue polling `session` and render `text` as a plain screen, using `screen`/`incomplete` as before. The current window snapshot supplies plain lines, not ANSI colours or styled cells, so this change adds no colour field and does not invent one.

### Review follow-up and Grok evidence (2027-01-01)

The three projection regressions were reproduced before correction. The remote-detail budget now expires only old extra detail, never desktop messages. Slash-prefixed prose is preserved, and detected secrets hide their matching lines. WSL conversation tests now pass 31 with one manual test ignored; legacy chat remains 4 passed with one manual test ignored.

Read-only native Grok evidence: the default home had 44 project transcript files and the sampled TX account had eight. The largest sampled files were 335,274 and 2,640,477 bytes. Their JSONL records have top-level `role` and `message.content`; content contains text and tool_use records (id/name/input). The larger sample contained 55 user records and 1,280 assistant records, with no tool-result records. These samples establish readable words and requested tool steps, but not completion or command output. No private text was copied to fixtures or reports. The corresponding session directory has a SQLite store; its schema has ItemTable and cursorDiskKV with text keys and BLOB values, not an established message/output schema. A normal read-only SQLite open through WSL failed with disk I/O error; an immutable schema-only read worked, which does not establish a coherent live WAL snapshot. TX does not decode these undocumented blobs or invent successful tool results. Rich Grok stays unavailable with the existing fallback until a reliable output/completion format is established. No Grok run was started.

The existing status fixture captures Grok 2.0.25's `│ > │` message box and a Resuming session spinner; both are already recognized. There is no fixture of the failing post-restart screen. Readiness rules therefore remain unchanged. A local diagnostic now saves only the shape of the last 12 visible lines when a Grok terminal is unknown, including an empty screen. Unicode letters, numbers and combining marks become `x`; control bytes are removed; each line is capped at 240 characters. At most three distinct consecutive shapes and their capture times are kept in the window. No session id, account, title, path or original screen is stored. Reading those shapes after the next affected restart supplies the evidence for a recognition fix; it is never sent automatically. Storage errors cannot block the terminal.

Live restart capture has not yet been tried.

### Partial Grok view (2027-01-01, supersedes fallback-only note above)

Grok's recorded text and requested tool steps are now displayed for the exact owned main session. The reader requires a valid session UUID from TX, session metadata under that account's home with the same sessionId and a canonical workspace match, and exactly one matching `agent-host/projects/*/agent-transcripts/<session>/<session>.jsonl` inside that home. A missing, ambiguous, different-account/project/session or revoked terminal returns no conversation. Metadata is bounded to 16 KiB; project lookup refuses more than 512 directories. Authorization and session checks still run again after the read. Neutral fixtures contain no copied private words.

Shell and StrReplace map to command/edit cards. Text remains Markdown; recorded edit snippets/new contents are shown as requests, not applied changes. Steps have state `recorded`, with no success checkmark or applied-line counts. Full retained command/snippets remain available to the phone through lazy step reads. Desktop cards have bounded previews and the same output-unavailable explanation. Grok's desktop chat is deliberately read-only while resumed message-box recognition remains unverified: no composer, choice buttons, microphone or model commands; the terminal is one click away. Native Grok gets the Chat button. The desktop's existing WSL chat restriction remains; remote WSL reads use the shared helper and require equivalent session binding.

Live Windows, Grok and phone routing remains unverified.

### Reader and desktop image memory lifecycle

Rich parsing now scans 64 KiB chunks within the same 24 MiB window. The 15 MiB record and 10 MiB picture limits remain; unfinished payloads stay on disk until the record is complete. Desktop replies do not clone private remote detail. An ended terminal releases its reader; five minutes without use expires it (background checks every 15 seconds). A reloaded reader has a fresh revision/key scope, so clients must replace their view when the revision changes as before.

Desktop chat panes share a 48 MiB original-image byte pool in their window. Removed or hidden pictures release their URLs, except the picture currently open large; returning to the chat reloads unchanged original bytes. Decoded/GPU image memory is additional and browser-owned. This does not change the phone's wire shapes, grants, image part limits or the phone page's own cache.

Memory implementation validation: 87 related Rust tests and 62 browser/pure-window tests pass, with two manual Rust tests ignored. TypeScript no-emit and diff checking pass. The same neutral probes show a 36.715 to 5.809 MiB cold-read heap peak, no retained unfinished-line payload, and 10 to 2 MiB picture Blob retention (zero when hidden). These are not native Windows/GPU/RSS measurements; see the report for exact scope and the Windows measurement plan.
