/** A QR code for text of up to 1,250 bytes, made here, so that a pairing code never goes to a website. Byte mode, error correction L. */
const CHECK=[7,10,15,20,26,18,20,24,30,18,20,24,26,30,22,24,28,30,28,28,28,28,30,30,26],BLOCKS=[1,1,1,1,1,2,2,2,2,4,4,4,4,4,6,6,6,6,7,8,8,9,9,10,12];
/** How many modules carry data and checks in this version. */
const room=(v:number)=>{let n=(16*v+128)*v+64;if(v>=2){const a=Math.floor(v/7)+2;n-=(25*a-10)*a-55;if(v>=7)n-=36;}return n;};
const dataBytes=(v:number)=>Math.floor(room(v)/8)-CHECK[v-1]*BLOCKS[v-1];
const times=(x:number,y:number)=>{let z=0;for(let i=7;i>=0;i--){z=(z<<1)^((z>>>7)*0x11d);z^=((y>>>i)&1)*x;}return z;};
function divisor(degree:number){const r=Array<number>(degree).fill(0);r[degree-1]=1;let root=1;for(let i=0;i<degree;i++){for(let j=0;j<degree;j++){r[j]=times(r[j],root);if(j+1<degree)r[j]^=r[j+1];}root=times(root,2);}return r;}
function remainder(data:number[],by:number[]){const r=by.map(()=>0);for(const b of data){const f=b^r.shift()!;r.push(0);by.forEach((c,i)=>{r[i]^=times(c,f);});}return r;}
function places(v:number,size:number){if(v===1)return[];const n=Math.floor(v/7)+2,step=Math.floor((v*8+n*3+5)/(n*4-4))*2,r=[6];for(let p=size-7;r.length<n;p-=step)r.splice(1,0,p);return r;}
export function qr(text:string):boolean[][]{
 const bytes=[...new TextEncoder().encode(text)];let v=1;const need=()=>4+(v<10?8:16)+bytes.length*8;
 while(v<=25&&need()>dataBytes(v)*8)v++;if(v>25)throw Error('This text is too long for a QR code.');
 const bits:number[]=[],put=(value:number,n:number)=>{for(let i=n-1;i>=0;i--)bits.push((value>>>i)&1);};
 put(4,4);put(bytes.length,v<10?8:16);for(const b of bytes)put(b,8);const most=dataBytes(v)*8;put(0,Math.min(4,most-bits.length));put(0,(8-bits.length%8)%8);for(let p=0xec;bits.length<most;p^=0xec^0x11)put(p,8);
 const data:number[]=[];for(let i=0;i<bits.length;i+=8)data.push(parseInt(bits.slice(i,i+8).join(''),2));
 // Blocks with their checks, then woven together.
 const count=BLOCKS[v-1],checks=CHECK[v-1],all=Math.floor(room(v)/8),short=count-all%count,length=Math.floor(all/count),by=divisor(checks),blocks:(number|undefined)[][]=[];
 for(let i=0,k=0;i<count;i++){const d=data.slice(k,k+length-checks+(i<short?0:1));k+=d.length;const e=remainder(d,by),b:(number|undefined)[]=[...d];if(i<short)b.push(undefined);blocks.push(b.concat(e));}
 const words:number[]=[];for(let i=0;i<blocks[0].length;i++)for(const b of blocks)if(b[i]!==undefined)words.push(b[i]!);
 const size=v*4+17,on=Array.from({length:size},()=>Array<boolean>(size).fill(false)),fixed=on.map(r=>r.map(()=>false)),set=(x:number,y:number,dark:boolean)=>{on[y][x]=dark;fixed[y][x]=true;};
 for(let i=0;i<size;i++){set(6,i,i%2===0);set(i,6,i%2===0);}
 for(const [cx,cy] of [[3,3],[size-4,3],[3,size-4]])for(let dy=-4;dy<=4;dy++)for(let dx=-4;dx<=4;dx++){const d=Math.max(Math.abs(dx),Math.abs(dy)),x=cx+dx,y=cy+dy;if(x>=0&&x<size&&y>=0&&y<size)set(x,y,d!==2&&d!==4);}
 const at=places(v,size),last=at.length-1;at.forEach((x,i)=>at.forEach((y,j)=>{if(i===0&&j===0||i===0&&j===last||i===last&&j===0)return;for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++)set(x+dx,y+dy,Math.max(Math.abs(dx),Math.abs(dy))!==1);}));
 const format=(mask:number)=>{const d=1<<3|mask;let r=d;for(let i=0;i<10;i++)r=(r<<1)^((r>>>9)*0x537);const b=(d<<10|r)^0x5412,bit=(i:number)=>((b>>>i)&1)!==0;for(let i=0;i<=5;i++)set(8,i,bit(i));set(8,7,bit(6));set(8,8,bit(7));set(7,8,bit(8));for(let i=9;i<15;i++)set(14-i,8,bit(i));for(let i=0;i<8;i++)set(size-1-i,8,bit(i));for(let i=8;i<15;i++)set(8,size-15+i,bit(i));set(8,size-8,true);};
 format(0);
 if(v>=7){let r=v;for(let i=0;i<12;i++)r=(r<<1)^((r>>>11)*0x1f25);const b=v<<12|r;for(let i=0;i<18;i++){const dark=((b>>>i)&1)!==0,x=size-11+i%3,y=Math.floor(i/3);set(x,y,dark);set(y,x,dark);}}
 let k=0;for(let right=size-1;right>=1;right-=2){if(right===6)right=5;for(let up=0;up<size;up++)for(let j=0;j<2;j++){const x=right-j,y=((right+1)&2)===0?size-1-up:up;if(!fixed[y][x]&&k<words.length*8){on[y][x]=((words[k>>>3]>>>(7-(k&7)))&1)!==0;k++;}}}
 const RULES:((x:number,y:number)=>boolean)[]=[(x,y)=>(x+y)%2===0,(_,y)=>y%2===0,x=>x%3===0,(x,y)=>(x+y)%3===0,(x,y)=>(Math.floor(x/3)+Math.floor(y/2))%2===0,(x,y)=>x*y%2+x*y%3===0,(x,y)=>(x*y%2+x*y%3)%2===0,(x,y)=>((x+y)%2+x*y%3)%2===0];
 const flip=(m:number)=>{for(let y=0;y<size;y++)for(let x=0;x<size;x++)if(!fixed[y][x]&&RULES[m](x,y))on[y][x]=!on[y][x];};
 // The mask that is easiest to read.
 const cost=()=>{let c=0,dark=0;const line=(get:(i:number)=>boolean)=>{let run=0,was:boolean|undefined,s='';for(let i=0;i<size;i++){const b=get(i);s+=b?1:0;if(b===was){run++;if(run===5)c+=3;else if(run>5)c++;}else{was=b;run=1;}}for(const p of ['10111010000','00001011101'])for(let i=s.indexOf(p);i>=0;i=s.indexOf(p,i+1))c+=40;};
  for(let i=0;i<size;i++){line(j=>on[i][j]);line(j=>on[j][i]);}
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){if(on[y][x])dark++;if(x&&y&&on[y][x]===on[y-1][x]&&on[y][x]===on[y][x-1]&&on[y][x]===on[y-1][x-1])c+=3;}
  return c+Math.floor(Math.abs(dark*20-size*size*10)/(size*size))*10;};
 let best=0,least=Infinity;for(let m=0;m<8;m++){flip(m);format(m);const c=cost();if(c<least){least=c;best=m;}flip(m);}
 flip(best);format(best);return on;
}
/** Always black on white with its white edge, in every look: cameras need that. */
export function qrPicture(text:string,label:string):SVGSVGElement{
 const on=qr(text),n=on.length+8,svg=document.createElementNS('http://www.w3.org/2000/svg','svg'),back=document.createElementNS(svg.namespaceURI,'rect'),dots=document.createElementNS(svg.namespaceURI,'path');
 svg.setAttribute('viewBox',`0 0 ${n} ${n}`);svg.setAttribute('role','img');svg.setAttribute('aria-label',label);svg.setAttribute('shape-rendering','crispEdges');back.setAttribute('width',String(n));back.setAttribute('height',String(n));back.setAttribute('fill','#fff');
 dots.setAttribute('d',on.flatMap((row,y)=>row.flatMap((dark,x)=>dark?[`M${x+4} ${y+4}h1v1h-1z`]:[])).join(''));dots.setAttribute('fill','#000');svg.append(back,dots);return svg as SVGSVGElement;
}
