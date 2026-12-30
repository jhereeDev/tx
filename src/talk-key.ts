/** The key the user holds to talk. Kept on this PC, the same for every project. */
export type TalkKey={code:string;ctrl?:boolean;alt?:boolean;shift?:boolean};
type Press=Pick<KeyboardEvent,'code'|'ctrlKey'|'altKey'|'shiftKey'|'metaKey'>;
const STORE='ax.talk-key.v1',FIRST:TalkKey={code:'F11'};
/** Alone these do nothing else in TX or in the AIs. */
const ALONE=/^(F1|F11|F1[3-9]|F2[0-4]|Pause|ScrollLock|Insert|ControlRight)$/,WITH=/^(F([1-9]|1\d|2[0-4])|Space|Pause|Insert)$/;
const NAMES:Record<string,string>={ControlRight:'Right Ctrl',ScrollLock:'Scroll Lock'};
export const keyName=(k:TalkKey)=>[k.ctrl&&'Ctrl',k.alt&&'Alt',k.shift&&'Shift',NAMES[k.code]??k.code].filter(Boolean).join('+');
/** Shift, Ctrl and the like on their way to a combination. */
export const unfinished=(e:Press)=>/^(ControlLeft|Shift(Left|Right)|Alt(Left|Right)|Meta(Left|Right))$/.test(e.code);
export function readKey(e:Press):TalkKey{return e.code==='ControlRight'?{code:e.code}:{code:e.code,...(e.ctrlKey?{ctrl:true}:{}),...(e.altKey?{alt:true}:{}),...(e.shiftKey?{shift:true}:{})};}
/** Why this key cannot be used, or nothing. */
export function refuseKey(k:TalkKey):string|undefined{
 const name=keyName(k);
 if(!k.ctrl&&!k.alt&&!k.shift){if(ALONE.test(k.code))return;return /^F\d+$/.test(k.code)?`${name} already does something in TX or in an AI.`:`${name} alone is needed for typing. Add Ctrl or Alt, or use F1, F11, Insert, Pause or Right Ctrl.`;}
 if(!WITH.test(k.code))return`Use Ctrl, Alt or Shift with Space or an F key. ${name} could be a shortcut of TX or an AI.`;
 if(/^(Alt\+F4|Alt\+Space|Shift\+Space|Ctrl\+Space|Shift\+F10|Shift\+F3|Ctrl\+F4|Ctrl\+F5|Shift\+F5|Shift\+Insert|Ctrl\+Insert)$/.test(name))return`${name} already has a meaning in Windows or TX.`;
}
export function talkKey():TalkKey{try{const k=JSON.parse(localStorage.getItem(STORE)??'null');if(k&&typeof k.code==='string'){const own={code:k.code,...(k.ctrl===true?{ctrl:true}:{}),...(k.alt===true?{alt:true}:{}),...(k.shift===true?{shift:true}:{})};if(!refuseKey(own))return own;}}catch{/* Use the first one. */}return FIRST;}
export const setTalkKey=(k:TalkKey)=>localStorage.setItem(STORE,JSON.stringify(k));
export const isKey=(k:TalkKey,e:Press)=>e.code===k.code&&!e.metaKey&&(k.code==='ControlRight'?!e.altKey&&!e.shiftKey:e.ctrlKey===!!k.ctrl&&e.altKey===!!k.alt&&e.shiftKey===!!k.shift);
