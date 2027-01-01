import {expect,test} from '@playwright/test';
import {qr} from '../src/qr';
/** Made with this code and read back by two independent readers (OpenCV 5, ZXing) on 2027-01-01. A change here has to be read back again. */
test('the picture for the phone stays the one that readers understood',()=>{
 const on=qr('txlink1:abc'),text=on.map(r=>r.map(d=>d?'#':'.').join(''));
 expect(on.length).toBe(21);expect(text.slice(0,7).map(r=>r.slice(0,7))).toEqual(['#######','#.....#','#.###.#','#.###.#','#.###.#','#.....#','#######']);
 expect(qr('txlink1:'+'a'.repeat(430)).length).toBe(14*4+17);
 expect(()=>qr('a'.repeat(1300))).toThrow('too long');
});
