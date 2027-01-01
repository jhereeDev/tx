"""One explicit tiny subscription-backed CLI probe. Writes only synthetic public hook fields.
Run manually; never part of tests. CLI auth must be verified separately before invoking.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

if len(sys.argv) == 3 and sys.argv[1] == 'hook':
    event = json.load(sys.stdin)
    safe = {k: event.get(k) for k in ['hook_event_name', 'prompt', 'prompt_id', 'session_id', 'transcript_path', 'stop_hook_active']}
    safe['keys'] = sorted(event)
    safe['background_count'] = len(event.get('background_tasks') or [])
    safe['cron_count'] = len(event.get('session_crons') or [])
    with open(sys.argv[2], 'a', encoding='utf-8') as f:
        f.write(json.dumps(safe) + '\n')
    sys.exit(0)

if len(sys.argv) != 2:
    raise SystemExit('Usage: python probe-task-hooks.py <absolute-claude-executable>')
folder = Path(tempfile.mkdtemp(prefix='tx112-hook-'))
events = folder / 'events.jsonl'
quoted = lambda s: '"' + str(s).replace('\\', '/').replace('"', '\\"') + '"'
command = ' '.join([quoted(sys.executable), quoted(Path(__file__).resolve()), 'hook', quoted(events)])
settings = folder / 'settings.json'
settings.write_text(json.dumps({'hooks': {name: [{'hooks': [{'type': 'command', 'command': command, 'timeout': 10}]}] for name in ['UserPromptSubmit', 'Stop']}}), encoding='utf-8')
env = dict(os.environ)
for key in ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL']:
    env.pop(key, None)
result = subprocess.run([sys.argv[1], '-p', 'Reply exactly: TX_HOOK_OK. Do not use tools.', '--settings', str(settings), '--tools', '', '--max-turns', '1', '--output-format', 'json'], cwd=folder, env=env, capture_output=True, text=True, timeout=90)
print(json.dumps({'exit': result.returncode, 'folder': str(folder), 'hooks': [json.loads(x) for x in events.read_text(encoding='utf-8').splitlines()] if events.exists() else []}))
