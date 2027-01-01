# Security notes

TX is an experimental local coding tool. Opening a terminal or enabling direct editing gives installed programs access under your OS account. A workspace is not a sandbox for arbitrary terminal commands.

Challenge runs generated tests as ordinary programs with your account's access. Only run it on projects and test commands you trust. The copy and its parent folders must not be changed by another process while Challenge uses them. TX checks paths before its file operations, but those checks and the later operations are not atomic against concurrent changes.

A failing test does not prove that its expected behavior is correct. Challenge's repeated runs, positive control and runner-output counts provide execution evidence, not an independent check of user intent. Read the test and its assumptions; an AI can be wrong about what the program should do, and runner output is not authenticated proof.

Another program running as you can change the saved rules or connections that TX loads for later AI launches. The saved list is trusted local configuration, not evidence of a fresh click or protection against another process with your account's file access. TX checks recognizable secret patterns, but TX cannot recognize every key or password. Never put credentials in rules, labels, commands, addresses or arguments; use the provider's sign-in or an environment-variable name.

Peer reviews use read-only adapters, but natural-language collaboration instructions and local consent files are not an adversarial security boundary. Keep one primary writer and inspect proposed changes. Unknown billing requires explicit consent; do not assume an account has no extra-usage charges.

TX allows a Grok terminal to run one shell command without asking: TX itself, with the session file of that terminal. It reaches the same tools the other AIs have, and nothing else.

Agent account credentials remain in provider CLI profiles or the native credential storage. Keep those directories outside projects. Do not commit app data, recovery records, API keys, CLI profiles, `.env` files or terminal transcripts. Check screenshots and handoffs before sharing them.

Local snapshots may include sensitive terminal content and may lag output by about ten seconds. Author-created session files currently have no automatic pruning. Review the terminal guide for their behavior.

For a security issue, avoid posting credentials, private projects or exploit details in a public issue. Use GitHub's private vulnerability-reporting feature if enabled for this repository. General reproducible bugs without sensitive data can be filed as normal issues.
