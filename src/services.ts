/** Services that sell AI by API key. The address is where the key goes, so it is fixed here and shown to the user. */
export type Service={id:string;name:string;provider:'openai'|'anthropic'|'openai-compatible';endpoint?:string;/** Where the user makes a key. */keys:string;hint?:string};
export const SERVICES:Service[]=[
 {id:'openrouter',name:'OpenRouter',provider:'openai-compatible',endpoint:'https://openrouter.ai/api/v1',keys:'openrouter.ai/settings/keys',hint:'One key for models of many companies.'},
 {id:'openai',name:'OpenAI (ChatGPT models)',provider:'openai',keys:'platform.openai.com/api-keys',hint:'A ChatGPT subscription does not include this. It is billed apart.'},
 {id:'anthropic',name:'Anthropic (Claude models)',provider:'anthropic',keys:'platform.claude.com/settings/keys',hint:'A Claude subscription does not include this. It is billed apart.'},
 {id:'google',name:'Google AI (Gemini)',provider:'openai-compatible',endpoint:'https://generativelanguage.googleapis.com/v1beta/openai',keys:'aistudio.google.com/apikey'},
 {id:'xai',name:'xAI (Grok models)',provider:'openai-compatible',endpoint:'https://api.x.ai/v1',keys:'console.x.ai'},
 {id:'deepseek',name:'DeepSeek',provider:'openai-compatible',endpoint:'https://api.deepseek.com/v1',keys:'platform.deepseek.com/api_keys'},
 {id:'mistral',name:'Mistral',provider:'openai-compatible',endpoint:'https://api.mistral.ai/v1',keys:'console.mistral.ai/api-keys'},
 {id:'groq',name:'Groq',provider:'openai-compatible',endpoint:'https://api.groq.com/openai/v1',keys:'console.groq.com/keys'},
 {id:'together',name:'Together AI',provider:'openai-compatible',endpoint:'https://api.together.ai/v1',keys:'api.together.ai/settings/api-keys'},
 {id:'other',name:'Another service',provider:'openai-compatible',endpoint:'',keys:'',hint:'Any service with an address in the style of OpenAI, also one on this PC.'},
];
/** Which one an account uses. */
export const serviceOf=(a:{provider:string;endpoint?:string})=>SERVICES.find(s=>s.provider===a.provider&&(s.endpoint??'')===(a.endpoint??'').replace(/\/+$/,''))??SERVICES.at(-1)!;
