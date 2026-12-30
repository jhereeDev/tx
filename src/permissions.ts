/** The one choice TX shows for how an AI asks. The flags behind it differ for each CLI. */
export type Access='normal'|'bypass'|'custom';
const FLAGS:Record<string,string[]>={claude:['--dangerously-skip-permissions'],codex:['--yolo','--dangerously-bypass-approvals-and-sandbox'],grok:['--always-approve','--yolo','--dangerously-skip-permissions']};
/** Anything else that changes what an AI may do. TX does not explain or rewrite these. */
const OTHER=/^(?:--permission-mode|--permission-prompts|--allow-dangerously-skip-permissions|--sandbox|--ask-for-approval|--full-auto|--approve-for-me|--not-so-yolo|-s|-a|--allow|--deny|--allowed-?tools|--disallowed-?tools|--settings)(?:=|$)|(?:ask_for_approval|approval_policy|sandbox_mode|permission_mode|default_permissions)\s*=/i;
/** Words after `--` are text for the CLI, not options. */
const options=(args:string[])=>{const end=args.indexOf('--');return end<0?args.length:end;};
export const hasAccess=(command:string)=>command in FLAGS;
export function accessOf(command:string,args:string[]):Access{
 const own=args.slice(0,options(args)),flags=FLAGS[command]??[];
 // -s means a session for Grok, not a sandbox.
 if(own.some(a=>OTHER.test(a)&&!(command==='grok'&&a==='-s')))return'custom';
 return own.some(a=>flags.includes(a))?'bypass':'normal';
}
export function withAccess(command:string,args:string[],access:Access):string[]{
 if(access==='custom')return args;
 const flags=FLAGS[command]??[],end=options(args),own=args.slice(0,end).filter(a=>!flags.includes(a));
 return[...own,...(access==='bypass'&&flags.length?[flags[0]]:[]),...args.slice(end)];
}
