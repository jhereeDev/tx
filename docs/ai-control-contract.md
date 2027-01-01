# AI control contract

TX exposes a window-owned action catalogue to its AI terminals. The catalogue describes available actions; it does not grant an AI authority to approve user confirmations.

One catalogue feeds the command list of the user and the AIs. No second list.

## Levels, set by TX per action, never by the caller
| Level | Meaning | Examples |
|---|---|---|
| `now` | Runs at once. TX shows what changed, with Undo where possible | theme, layout, open a view, notifications |
| `confirm` | TX prepares everything; the USER clicks once on a card in TX | bypass mode, starting or closing AIs, reset, delete, sharing, spending, updates |
| `user` | TX only opens the right place. The user finishes it | passwords, keys, sign-in |
Unknown or unlabelled actions are `confirm`. No AI can answer a card, change a level, or call the confirm route.
A card names the AI that asked, the exact change and its effect. It expires after 10 minutes, or when project, value or target changed.

## MCP tools for the AIs
- `tx_actions {query?}` -> `{actions:[{id,label,detail,level,args,value?}]}`; at most 40, with `more`.
- `tx_do {id, args?, why?}` -> `{request, state, message}`. Waits up to 5 s for a `now` action, else returns `waiting_for_window` or `waiting_for_user`.
- `tx_result {request}` -> `{state, message}`.
States: waiting_for_window, waiting_for_user, done, refused, failed, expired. "done" only after the window reported it.

## Window command `terminal_control {given}`
- `{action:'publish', catalogue:[...]}`: replaces the catalogue of this window and project.
- `{action:'take'}` -> requests for this window, each handed out once: `{request,id,args,why,from:{id,name},level}`.
- `{action:'finish', request, state, message}`.
Rust owns: caller identity (from its own terminal session, never from arguments), project binding, checking `id` and `args`
against the published catalogue, one-time handing out, expiry, limits (10 open requests per AI, 8 KiB args), and a record of who did what.
Args: `{name:{type:'string'|'number'|'boolean'|'choice',choices?,required?,max?}}`. Do not put secrets in arguments, values or records. Validation rejects recognized key-like shapes; it is not a detector for every possible secret.

## Implementation

See [terminal_control.rs](../src-tauri/src/terminal_control.rs) and [control.ts](../src/control.ts). The main-window route owns confirmation and execution; MCP exposes requests and results only.
