# Git inside TX — Rust/window contract

`git_control {given}` (every request includes `workspaceRoot`) is a main-window command, forwarded to the WSL helper with its Linux workspace path. The open workspace supplies the folder; requests cannot choose arbitrary repositories or run arbitrary Git arguments. AI control may request a prepared action but **must not call execute or answer confirmation cards**. Levels are assigned by Rust and match ai-control-contract.md; a caller cannot override them. Sign-in stays in Git's own credential tools (`user`); TX never accepts or returns passwords/tokens.

## Queries (`now`)

- `{action:"status"}`: `{head,branch,unborn,detached,upstream,ahead,behind,files:[{path,index,worktree,conflict}],operation:null|"merge"|"rebase"|"cherryPick"|"revert",activeAis,repository,remoteState:"lastFetched"}`. Ahead/behind refer to the last fetched remote state and are labelled as such.
- `{action:"branches"}`: `{branches:[{name,oid,current,remote,upstream,worktree?}]}`.
- `{action:"log",cursor?,limit?:50}`: `{commits:[{oid,parents,subject,author,at,refs}],cursor:null|string,limited:boolean}`. The cursor pins the original tips and `limited` flag so later pages cannot silently move to another history. Start from the 60 newest distinct local/remote branch tips (commit date), plus HEAD. Set `limited:true` when additional branch tips were omitted. Tags label displayed commits but never seed history. Stash and TX private refs are excluded from both tips and decorations.
- `{action:"show",commit}`: `{oid,parents,subject,changes:[{path,status}],patch,truncated}`; literal resolved commit ID, bounded output, no external diff/textconv.
- `{action:"tags"}`: `{tags:[{name,oid}]}`.
- `{action:"remotes"}`: `{remotes:[{name,host,fetchAddress,pushAddress}]}`. No credential-bearing URLs are returned.
- `{action:"stashes"}`: `{stashes:[{id,oid,subject}]}`; IDs are Git's stash references but execution binds their object IDs.
- `{action:"conflicts"}`: `{files:[{path,base,ours,theirs}],operation,oursMeaning,theirsMeaning}`. During rebase, “ours” is the rebased-onto side; the window must use these labels.
- `{action:"openConflict",path}` validates the path and returns `{path}` for the existing editor.
- `{action:"recoveries"}`: `{checkpoints:[{id,at,label,head,files,operation}]}`. These are local, private recovery records.

## Prepare → execute → result

`{action:"prepare",operation,args:{...}}` performs validation and returns:

```json
{"planId":"opaque-id","operation":"push","level":"confirm","expiresAt":1798734600,"summary":"Push 2 commits to origin / main.","details":{"remote":"origin","host":"example.invalid","address":"https://example.invalid/team/repository.git","destination":"refs/heads/main","before":"1111111111111111111111111111111111111111","after":"3333333333333333333333333333333333333333","commits":[{"oid":"2222222222222222222222222222222222222222","subject":"Add greeting"},{"oid":"3333333333333333333333333333333333333333","subject":"Keep greeting after reload"}]},"activeAis":[],"checkpointRequired":false}
```

`{action:"execute",planId,confirmed:true}` is window-only. It returns `{jobId,state:"running"}`. For `now` plans confirmed can be omitted; confirm plans require the user's card. The plan is single-use and expires after 10 minutes. Before starting, Rust compares HEAD, index, refs, relevant working files, arguments and remote destination against the prepared state. A stale plan is refused rather than silently refreshed. One common-repository lock covers linked worktrees too; another operation is refused with a plain message.

`{action:"result",jobId}` returns `{jobId,state:"running"|"done"|"failed"|"stopped"|"interrupted",message,checkpointId?,result?}`. Result is done only after Git exits successfully. Cancellation may leave a Git operation that needs Continue or Abort; status describes what actually remains. Process restarts never replay a mutation.

`{action:"stop",jobId}` cancels that job and its subprocesses. All commands have bounded time/output and closed stdin. Network calls use Git's configured authentication with terminal prompting disabled; a credential prompt or helper cannot hang forever. Errors are plain summaries, not raw stderr that could contain credentials.

## Explicit Git sign-in (`user`)

`{action:"signIn",workspaceRoot,remote}` is a direct main-window action. It cannot be prepared or executed through an AI plan. It starts a normal stoppable job, with `GCM_INTERACTIVE=Auto` and a three-minute deadline, and runs `git ls-remote` against that remote's configured push address. Git Credential Manager may open its own browser/window; TX never asks for or returns credentials. Terminal prompting stays disabled. All other Git jobs retain `GCM_INTERACTIVE=Never` and their usual time limit.

If no credential manager or other configured authentication can satisfy a private remote, the job fails with an instruction to install Git Credential Manager or sign in using Git outside TX. A public/local remote can succeed without any sign-in; success means Git reached it, not that TX verified a logged-in account. No real credential UI was exercised in the automated tests.

## Operations and arguments

| Operation | Args | Level |
|---|---|---|
| add, unstage | `paths:string[]` or `all:true` | now |
| commit, amend | `message:string` | confirm |
| fetch | `remote:string` | now |
| pull | `remote:string,branch:string` | confirm |
| push | `remote:string,branch:string` | confirm |
| branchCreate | `name:string,start?:commit` | now |
| branchSwitch | `name:string` | confirm |
| branchRename | `name:string,newName:string` | confirm |
| branchDelete | `name:string` | confirm |
| merge, rebase | `target:branch-or-commit` | confirm |
| conflictTake | `path:string,side:"ours"|"theirs"` | confirm |
| continue, abort | `{}` (current operation is bound by the plan) | confirm |
| stashSave | `message?:string` (includes untracked files) | confirm |
| stashApply, stashDrop | `stash:string` | confirm |
| tagCreate | `name:string,target?:commit` | now |
| tagDelete | `name:string` | confirm |
| undoCommit | `{}` (keep working files and index) | confirm |
| discard | `paths:string[]` (working files only) | confirm |
| cherryPick, revert | `commit:string,mainline?:number` (required for a merge commit) | confirm |
| recover | `checkpointId:string` | confirm |

`undoCommit` preview details include `shared:true|false`, derived only from the last fetched remote-tracking refs. Show a warning when true, without refusing the action; false is not a live assertion that nobody has this commit.

Pull is fetch plus fast-forward only; divergent histories ask the user to choose Merge or Rebase. Amend refuses when HEAD is known on a remote; configured remotes must be checked successfully, so stale tracking refs do not establish “not pushed”. Amend checks remove all temporary `refs/tx/verify/*` refs on success and failure, including leftovers from previous checks. No force-push action is exposed. The push card must show `details.address` and `details.destination` as well as the commits. Addresses omit authentication, query and fragment text. Push always proves fast-forward ancestry first and binds exact old/new IDs; a compare-only lease prevents a race after the preview. A non-fast-forward target is refused even when a card is confirmed. The lease is never permission to overwrite history.

Paths are project-relative, literal and checked for containment, symlink traversal and option prefixes. Names are checked with Git's ref rules; revision arguments are resolved to object IDs before mutation. Git commands use fixed argv, never shell strings; `--` precedes paths. Branches checked out in another linked worktree cannot be deleted or rewritten by these actions. Remote configuration is view-only.

## Checkpoints and recovery

Before operations that can lose/rewrite work, TX saves exact file bytes, index state, HEAD/ref identity and any affected deleted reference in private local storage. If a complete recovery record cannot be made (size, unsafe paths, unreadable files), the action does not run. Recovery itself is a confirmed action with a fresh checkpoint. No recovery overwrites a ref that has changed since the original action without a new preview. The window links checkpointId to the Recovery view on both success and failure. Ignored files that Git could overwrite must be protected or cause a refusal; silently omitting them from recovery is not allowed.

Retention keeps at most 30 total checkpoints, newest first, within 1 GiB of private recovery storage per common repository. Running/interrupted work and checkpoints belonging to unfinished Git operations are protected. When protected records prevent meeting the allowance, TX refuses a new mutation rather than deleting recovery data. Other valid completed checkpoints may be removed oldest-first to make space; their TX recovery refs and unused backup blobs are removed too. Git itself later reclaims unreachable Git objects; this allowance does not cap the whole `.git` directory. Pages, used plans, completed jobs and unused plans older than seven days are cleaned. Unfinished jobs and unreadable records are not silently discarded.

Before pull/switch/merge/rebase the plan includes connected AIs working in that folder, by name. The card explains that the files will change under them; no AI is silently stopped. A change to the connected AI list or the repository invalidates a prepared plan. Working copies, unborn branches, detached HEAD and repositories with no remote are represented explicitly rather than treated as errors.

## Example answers

Empty repository:
```json
{"head":null,"branch":"main","unborn":true,"detached":false,"upstream":null,"ahead":null,"behind":null,"files":[{"path":"hello world.txt","index":"?","worktree":"?","conflict":false}],"operation":null,"activeAis":[],"repository":"opaque-repository-id"}
```

Finished commit:
```json
{"jobId":"job-example","state":"done","message":"Git finished this action.","checkpointId":"checkpoint-example","result":{"head":"3333333333333333333333333333333333333333"}}
```

Stale preview (plain error): `The repository changed. Review this action again.`

## Limits and implementation

Automated tests use disposable repositories and local bare remotes. They do not establish real credential-manager behavior, native cancellation through every Git hook, or compatibility with every hosting service. Recovery storage does not replace a project backup.

See [git_control.rs](../src-tauri/src/git_control.rs), [Git window](../src/git-view.ts), [browser tests](../tests/git.spec.ts) and [AI control](ai-control-contract.md).
