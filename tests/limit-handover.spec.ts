import {test,expect} from '@playwright/test';
import {successor,transfer,type Writer} from '../src/limit-handover';
const source:Writer={id:1,account:'old',folder:'copy',ready:true,room:100};
const next:Writer={id:2,account:'new',folder:'copy',ready:true,room:20};
test('a limit handover needs a known free idle writer in the same folder',()=>{
 expect(successor(source,[{...next,room:null},{...next,id:3,folder:'main'},{...next,id:4,ready:false},{...next,id:5,account:'old'}])).toBeUndefined();
 expect(successor(source,[{...next,id:3,room:80},next])?.id).toBe(2);
});
test('stop and cancel reset happen before ownership and delivery',async()=>{
 const order:string[]=[];expect(await transfer(source,[next],{stop:async()=>{order.push('stop');},retire:()=>{order.push('cancel reset');},move:async()=>{order.push('move');},send:async()=>{order.push('send');}})).toBe(2);
 expect(order).toEqual(['stop','cancel reset','move','send']);
});
test('failed cleanup never assigns or sends to a second writer',async()=>{
 const order:string[]=[];await expect(transfer(source,[next],{stop:async()=>{throw Error('cleanup unknown');},retire:()=>{order.push('retire');},move:async()=>{order.push('move');},send:async()=>{order.push('send');}})).rejects.toThrow('cleanup unknown');expect(order).toEqual([]);
});
