/* Минимальный zip без внешних библиотек: чтение (store и deflate) и запись (store).
   Нужен для резервной копии и для установки обновления прямо в настройках. */
(function(){
  const te=new TextEncoder(), td=new TextDecoder();
  const CRC_T=(()=>{ const t=new Uint32Array(256); for(let n=0;n<256;n++){ let c=n; for(let k=0;k<8;k++) c=c&1?0xEDB88320^(c>>>1):c>>>1; t[n]=c>>>0; } return t; })();
  function crc32(u8){ let c=0xFFFFFFFF; for(let i=0;i<u8.length;i++) c=CRC_T[(c^u8[i])&255]^(c>>>8); return (c^0xFFFFFFFF)>>>0; }

  function safeName(n){
    if(!n||n.startsWith('/')||/^[a-zA-Z]:/.test(n)||n.includes('\\')) return false;
    return !n.split('/').some(p=>p==='..'||p==='');
  }

  async function inflateRaw(u8){
    const s=new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(s).arrayBuffer());
  }

  // Читает zip из ArrayBuffer и возвращает [{name, data}]. Бросает Error с понятной причиной.
  async function readZip(buf){
    const b=new Uint8Array(buf), dv=new DataView(buf);
    let eocd=-1;
    for(let i=b.length-22;i>=Math.max(0,b.length-22-65557);i--){ if(dv.getUint32(i,true)===0x06054b50){ eocd=i; break; } }
    if(eocd<0) throw new Error('не похоже на zip-файл');
    const count=dv.getUint16(eocd+10,true), cdOff=dv.getUint32(eocd+16,true);
    const out=[]; let p=cdOff;
    for(let k=0;k<count;k++){
      if(dv.getUint32(p,true)!==0x02014b50) throw new Error('повреждённый каталог zip');
      const flags=dv.getUint16(p+8,true), method=dv.getUint16(p+10,true);
      const csize=dv.getUint32(p+20,true), nlen=dv.getUint16(p+28,true), xlen=dv.getUint16(p+30,true), clen=dv.getUint16(p+32,true);
      const lho=dv.getUint32(p+42,true);
      const name=td.decode(b.subarray(p+46,p+46+nlen));
      p+=46+nlen+xlen+clen;
      if(flags&1) throw new Error('zip с паролем не поддерживается');
      if(name.endsWith('/')) continue;                       // папка
      if(!safeName(name)) throw new Error('опасное имя файла в zip: '+name);
      if(dv.getUint32(lho,true)!==0x04034b50) throw new Error('повреждённый файл в zip: '+name);
      const ln=dv.getUint16(lho+26,true), lx=dv.getUint16(lho+28,true);
      const raw=b.subarray(lho+30+ln+lx, lho+30+ln+lx+csize);
      let data;
      if(method===0) data=new Uint8Array(raw);
      else if(method===8) data=await inflateRaw(raw);
      else throw new Error('неизвестный способ сжатия в zip: '+name);
      out.push({name, data});
    }
    return out;
  }

  // Пишет zip (без сжатия). entries: [{name, data: Uint8Array}] → Uint8Array
  function makeZip(entries){
    const parts=[], central=[]; let off=0;
    const u16=v=>{ const a=new Uint8Array(2); new DataView(a.buffer).setUint16(0,v,true); return a; };
    const u32=v=>{ const a=new Uint8Array(4); new DataView(a.buffer).setUint32(0,v>>>0,true); return a; };
    const date=new Date(), dosTime=(date.getHours()<<11)|(date.getMinutes()<<5)|(date.getSeconds()>>1), dosDate=((date.getFullYear()-1980)<<9)|((date.getMonth()+1)<<5)|date.getDate();
    for(const e of entries){
      const nb=te.encode(e.name), crc=crc32(e.data), sz=e.data.length;
      const head=[u32(0x04034b50),u16(20),u16(0x0800),u16(0),u16(dosTime),u16(dosDate),u32(crc),u32(sz),u32(sz),u16(nb.length),u16(0),nb];
      const hlen=head.reduce((s,x)=>s+x.length,0);
      parts.push(...head, e.data);
      central.push([u32(0x02014b50),u16(20),u16(20),u16(0x0800),u16(0),u16(dosTime),u16(dosDate),u32(crc),u32(sz),u32(sz),u16(nb.length),u16(0),u16(0),u16(0),u16(0),u32(0),u32(off),nb]);
      off+=hlen+sz;
    }
    const cdStart=off; let cdLen=0;
    for(const c of central){ parts.push(...c); cdLen+=c.reduce((s,x)=>s+x.length,0); }
    parts.push(u32(0x06054b50),u16(0),u16(0),u16(entries.length),u16(entries.length),u32(cdLen),u32(cdStart),u16(0));
    const total=parts.reduce((s,x)=>s+x.length,0), out=new Uint8Array(total); let q=0;
    for(const x of parts){ out.set(x,q); q+=x.length; }
    return out;
  }

  window.OVZip={readZip, makeZip, crc32, safeName};
})();
