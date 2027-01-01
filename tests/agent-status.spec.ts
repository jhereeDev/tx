import {test,expect} from '@playwright/test';
import {classify,acceptsMessage,saveGrokUnknownShape} from '../src/agent-status';
import {score} from '../src/palette';
const at=(screen:string,title='',progress=false)=>classify({screen,title,progress});
test('AI status follows markers the CLIs really show',()=>{
 // Captured from Claude Code 2.1.356 and Codex 0.179.0 without sending a prompt.
 expect(at('Trust this folder?\n❯ No, exit\n  Yes, I trust this folder\nenter to confirm · esc to cancel')).toBe('waiting');
 expect(at('','⠋ my-project')).toBe('working');
 expect(at('','[ ! ] Action Required | my-project')).toBe('waiting');
 expect(at('Would you like to run the following command?','⠙ my-project')).toBe('waiting');
 expect(at('✻ Thinking… (12s)')).toBe('working');
 expect(at('',"",true)).toBe('working');
 expect(at('❯ Try "how do I log an error?"\n  /snow to turn off','my-project')).toBe('ready');
 // Captured from Claude Code 2.1.358 while it was answering, and after it finished.
 expect(at('✶ Prestidigitating… (2s · ↓ 281 tokens · thinking)\n  ⎿  Tip: Run /install-slack-app\n────\n❯ \n────\n  ⏸ manual mode on · esc to interrupt','✳ Numbers 1 to 700')).toBe('working');
 expect(at('  696 697 698 699 700\n✻ Crunched for 4s · done 12:55 PM\n────\n❯ \n────\n  ⏸ manual mode on · ? for shortcuts','✳ Numbers 1 to 700')).toBe('ready');
 // Permission question of an MCP tool, both CLIs.
 expect(at(' Do you want to proceed?\n ❯ 1. Yes\n   3. No\n tab to amend · esc to cancel')).toBe('waiting');
 expect(at('  Allow the spike MCP server to run tool "ping"?\n  › 1. Allow\n    4. Cancel\n  enter to submit | esc to cancel')).toBe('waiting');
 // Captured from Grok 2.0.25: the title while it works, its first question, and its message box.
 for(const title of ['| - Waiting for response… - grok','/ - Thinking - grok','- - Thinking - grok','\\ - Running user_prompt_submit hook… - grok'])expect(at('',title)).toBe('working');
 expect(at('Do you trust the contents of this directory?\n Yes, proceed y\n No, quit n','grok')).toBe('waiting');expect(at('Worked for 17s\n│ > │','grok')).toBe('ready');expect(at(' | Resuming session…\n│ > │','grok')).toBe('working');
 // Nothing recognised is not the same as ready.
 expect(at('* a plain list item\n• another one')).toBe('unknown');expect(at('')).toBe('unknown');
});
test('palette ranking prefers whole words and rejects non-matches',()=>{
 expect(score('grid','Arrange terminals in a grid')!).toBeGreaterThan(score('grid','Go right, idle')??0);
 expect(score('lai','Launch all AIs')).toBeGreaterThan(0);expect(score('zzz','Launch all AIs')).toBeUndefined();
});
test('code is only inserted into a visible message box',()=>{
 for(const screen of ['ready\n❯ ','────\n❯ Try "fix the bug"\n────\n  ? for shortcuts','› Ask Codex to do anything\n  gpt-6-astra · ~/dev','│ > │','❯ earlier message\n● Done.\n❯ '])expect(acceptsMessage(screen),screen).toBe(true);
 for(const screen of ['','Loading','Allow this command?\n❯ ','❯ earlier message\n❯ 1. Yes\n  2. No','› 1. Yes, proceed (y)\n  2. No','❯ No, exit\n  Yes, I trust this folder\nenter to confirm · esc to cancel','Some new kind of prompt'])expect(acceptsMessage(screen),screen).toBe(false);
});

test('Grok unknown screen diagnostic stores only bounded shapes and cannot make it ready',()=>{
 const values=new Map<string,string>();const store={getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>{values.set(k,v);}};
 const screen='private prefix\n'+Array.from({length:14},(_,i)=>`│ password${i}=秘密 éA9 │`).join('\n');
 saveGrokUnknownShape(screen,store,100);
 const raw=values.get('tx.grok-unknown-shapes.v1')!;expect(raw).toBeTruthy();
 const rows=JSON.parse(raw);expect(rows).toHaveLength(1);expect(rows[0].shape.split('\n')).toHaveLength(12);
 expect(rows[0].shape).not.toMatch(/[^x\s│=]/u);
 expect(raw).not.toContain('password');expect(raw).not.toContain('秘密');
 saveGrokUnknownShape(screen,store,101);expect(JSON.parse(values.get('tx.grok-unknown-shapes.v1')!)).toHaveLength(1);
 for(let i=0;i<10;i++)saveGrokUnknownShape('│ '+'>'.repeat(i)+'a'.repeat(500),store,200+i);
 const latest=JSON.parse(values.get('tx.grok-unknown-shapes.v1')!);expect(latest).toHaveLength(3);expect(latest[2].shape.length).toBeLessThanOrEqual(240);
 saveGrokUnknownShape('',store,500);expect(JSON.parse(values.get('tx.grok-unknown-shapes.v1')!).at(-1).shape).toBe('');
 expect(classify({screen:'unrecognised restored screen',title:'grok'})).toBe('unknown');
 expect(()=>saveGrokUnknownShape(screen,{getItem:()=>{throw Error('blocked');},setItem:()=>{throw Error('blocked');}})).not.toThrow();
});
