/* Блок «Обновления» в настройках: версия, «Что нового», резервная копия, восстановление, установка обновления из zip.
   Работает вместе с settings.js (getH, idb, DB/ST, span) и lib/zip.js. */
(function(){
  const DATA='stream-overlay-data', ROOT_KEY='root';
  const S=window.OVSettings;                      // вызываем в момент работы, чтобы можно было подменить хранилище
  const span=p=>S.span(p), idb=()=>S.idb(), getH=()=>S.getH(), ST=S.ST;
  const cur=(window.OV_VERSION&&window.OV_VERSION.version)||'0';
  const $u=id=>document.getElementById(id);
  const enc=s=>new TextEncoder().encode(s);
  const bi=(ru,en)=>Object.assign(new Error(ru),{bi:[ru,en]});
  const say=(ru,en,c)=>{ const m=$u('updMsg'); m.innerHTML=span([ru,en]); m.className='note'+(c?' '+c:''); };
  const cmpVer=(a,b)=>{ const A=String(a).split('.').map(x=>parseInt(x,10)||0), B=String(b).split('.').map(x=>parseInt(x,10)||0);
    for(let i=0;i<Math.max(A.length,B.length);i++){ const d=(A[i]||0)-(B[i]||0); if(d) return d<0?-1:1; } return 0; };
  const stamp=()=>{ const d=new Date(), p=n=>String(n).padStart(2,'0'); return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+'-'+p(d.getHours())+p(d.getMinutes()); };

  /* архив может быть упакован с папкой-обёрткой (overlays-local/…) — снимаем её, если она одна */
  function unwrap(ents){
    const vj=ents.find(e=>/^[^/]+\/version\.js$/.test(e.name));
    const pre=vj?vj.name.slice(0,vj.name.indexOf('/')+1):'';
    if(!pre) return ents;
    return ents.filter(e=>e.name.startsWith(pre)).map(e=>({name:e.name.slice(pre.length), data:e.data}));
  }

  /* ---- хранение папки пакета (рядом с папкой данных) ---- */
  async function getRoot(){ try{ const d=await idb(); return await new Promise(res=>{ const q=d.transaction(ST).objectStore(ST).get(ROOT_KEY); q.onsuccess=()=>res(q.result||null); q.onerror=()=>res(null); }); }catch(e){ return null; } }
  async function setRoot(h){ try{ const d=await idb(); d.transaction(ST,'readwrite').objectStore(ST).put(h,ROOT_KEY); }catch(e){} }
  async function exists(dir,name,isDir){ try{ if(isDir) await dir.getDirectoryHandle(name); else await dir.getFileHandle(name); return true; }catch(e){ return false; } }
  async function pickRoot(){
    const h=await window.showDirectoryPicker({mode:'readwrite',id:'overlays-package'});
    if(!(await exists(h,'settings.html')&&await exists(h,'iphone.html')&&await exists(h,DATA,true)))
      throw bi('Это не папка пакета. Выбери папку, в которой лежат iphone.html, settings.html и папка stream-overlay-data.','This is not the package folder. Pick the folder that holds iphone.html, settings.html and the stream-overlay-data folder.');
    await setRoot(h); return h;
  }
  async function perm(h,mode){ if((await h.queryPermission({mode}))==='granted') return true; return (await h.requestPermission({mode}))==='granted'; }

  /* ---- файлы ---- */
  async function writeFile(dir,rel,bytes){
    const parts=rel.split('/'), name=parts.pop(); let d=dir;
    for(const p of parts) d=await d.getDirectoryHandle(p,{create:true});
    const fh=await d.getFileHandle(name,{create:true}); const w=await fh.createWritable(); await w.write(bytes); await w.close();
  }
  async function collectData(h){
    const out=[];
    async function walk(dir,prefix){
      for await (const [name,fh] of dir.entries()){
        if(fh.kind==='directory'){ if(prefix===''&&name==='backups') continue; await walk(fh,prefix+name+'/'); }
        else out.push({name:DATA+'/'+prefix+name, data:new Uint8Array(await (await fh.getFile()).arrayBuffer())});
      }
    }
    await walk(h,''); return out;
  }
  function downloadBytes(bytes,name){
    const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([bytes],{type:'application/zip'})); a.download=name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(a.href),4000);
  }

  /* ---- резервная копия ---- */
  async function makeBackup(){
    const h=await getH();
    if(!h) throw bi('Сначала выбери папку «stream-overlay-data» — нажми «Сохранить» внизу.','First choose the “stream-overlay-data” folder — press Save at the bottom.');
    if(!(await perm(h,'read'))) throw bi('Нет доступа к папке. Разреши доступ.','No access to the folder. Allow access.');
    const files=await collectData(h);
    const meta={app:'overlays-local',version:cur,date:new Date().toISOString(),data:DATA,files:files.length};
    const bytes=OVZip.makeZip([...files,{name:'backup.json',data:enc(JSON.stringify(meta,null,1))}]);
    return {bytes, name:'overlays-backup-'+stamp()+'.zip', count:files.length};
  }
  async function saveAutoBackup(){           // копия перед установкой или восстановлением — в stream-overlay-data/backups
    const h=await getH(); if(!h) return null;
    const b=await makeBackup();
    const bdir=await h.getDirectoryHandle('backups',{create:true});
    const fh=await bdir.getFileHandle(b.name,{create:true}); const w=await fh.createWritable(); await w.write(b.bytes); await w.close();
    return b.name;
  }

  /* ---- восстановление из копии ---- */
  async function restore(file){
    const h=await getH();
    if(!h) throw bi('Сначала выбери папку «stream-overlay-data».','First choose the “stream-overlay-data” folder.');
    if(!(await perm(h,'readwrite'))) throw bi('Нет доступа к папке. Разреши доступ.','No access to the folder. Allow access.');
    const ents=unwrap(await OVZip.readZip(await file.arrayBuffer()));
    if(!ents.find(e=>e.name==='backup.json')) throw bi('Это не копия настроек (нет backup.json).','This is not a settings backup (no backup.json).');
    const files=ents.filter(e=>e.name.startsWith(DATA+'/'));
    if(!files.some(e=>e.name===DATA+'/config.js')) throw bi('В копии нет config.js.','The backup has no config.js.');
    const kept=await saveAutoBackup();             // текущее состояние сохраняем, прежде чем заменить
    for(const e of files) await writeFile(h,e.name.slice(DATA.length+1),e.data);
    return {n:files.length, kept};
  }

  /* ---- установка обновления ---- */
  async function install(file){
    const ents=unwrap(await OVZip.readZip(await file.arrayBuffer()));
    const names=ents.map(e=>e.name);
    for(const need of ['version.js','settings.html','iphone.html','notch.html'])
      if(!names.includes(need)) throw bi('В файле нет «'+need+'». Это не файл обновления.','The file has no “'+need+'”. It is not an update file.');
    const vtxt=new TextDecoder().decode(ents.find(e=>e.name==='version.js').data);
    const m=vtxt.match(/version:\s*'([\d.]+)'/);
    if(!m) throw bi('Не нашёл номер версии в обновлении.','Could not find the version number in the update.');
    const nv=m[1], c=cmpVer(nv,cur);
    if(c<0&&!confirm('В файле версия '+nv+', а стоит '+cur+' (старее). Всё равно установить? Резервная копия будет сделана.\n\nThe file is version '+nv+', older than the installed '+cur+'. Install anyway? A backup will be made.')) return null;
    if(c===0&&!confirm('Такая версия уже стоит ('+cur+'). Переустановить?\n\nThis version is already installed ('+cur+'). Reinstall?')) return null;
    const code=ents.filter(e=>!e.name.startsWith(DATA+'/')&&e.name!=='backup.json');   // данные пользователя из обновления не берём
    let root=await getRoot();
    if(!root||!(await perm(root,'readwrite'))) throw bi('Сначала выбери папку пакета.','First choose the package folder.');
    const dataH=await getH();
    const kept=dataH?await saveAutoBackup():null;
    for(const e of code){ if(!OVZip.safeName(e.name)) continue; await writeFile(root,e.name,e.data); }
    return {nv, count:code.length, kept};
  }

  /* ---- интерфейс ---- */
  async function rootState(){
    const r=await getRoot(); if(!r) return 'none';
    try{ return (await r.queryPermission({mode:'readwrite'}))==='granted'?'ok':'prompt'; }catch(e){ return 'none'; }
  }
  async function refreshUpd(){
    const st=await rootState();
    $u('updRootBtn').hidden=st==='ok';
    $u('updRootBtn').innerHTML=st==='prompt'?span(['Разрешить доступ к папке пакета','Allow access to the package folder']):span(['Выбрать папку пакета','Choose the package folder']);
    $u('updRootHint').innerHTML=st==='ok'?'':span(['Один раз выбери папку пакета (где лежат iphone.html и settings.html). Потом обновление ставится перетаскиванием.','Pick the package folder once (where iphone.html and settings.html are). After that, drop the update file.']);
    $u('updDrop').classList.toggle('off',st!=='ok');
  }
  function renderChanges(){
    const box=$u('updChanges'); const list=window.OV_CHANGES||[];
    box.innerHTML=list.map(v=>`<div class="updrel${v.version===cur?' cur':''}"><b>${span(['Версия','Version'])} ${v.version}</b> <span class="note">${v.date}${v.version===cur?' · '+span(['установлена','installed']):''}</span><ul>${v.ru.map((t,i)=>`<li>${span([t,v.en[i]||t])}</li>`).join('')}</ul></div>`).join('');
  }
  function init(){
    const body=$u('updBody');
    $u('updVer').textContent=cur;
    $u('updStatus').innerHTML=span(['Установлена версия '+cur+' ('+((window.OV_VERSION||{}).date||'')+')','Installed version '+cur+' ('+((window.OV_VERSION||{}).date||'')+')']);
    renderChanges();
    $u('updToggle').addEventListener('click',()=>{ body.hidden=!body.hidden; if(!body.hidden) refreshUpd(); });
    $u('updWhat').addEventListener('click',()=>{ $u('updChanges').hidden=!$u('updChanges').hidden; });
    $u('updRootBtn').addEventListener('click',async()=>{
      try{
        const st=await rootState();
        if(st==='prompt'){ const r=await getRoot(); if(!(await perm(r,'readwrite'))) throw bi('Доступ не разрешили.','Access was not allowed.'); }
        else await pickRoot();
        say('Папка пакета выбрана. Теперь можно перетащить обновление.','Package folder chosen. You can drop the update now.','ok');
      }catch(e){ if(e&&e.name==='AbortError') return; say(...(e.bi||[e.message,e.message]),'err'); }
      refreshUpd();
    });
    const drop=$u('updDrop'), file=$u('updFile');
    drop.addEventListener('click',()=>file.click());
    drop.addEventListener('keydown',e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); file.click(); } });
    ['dragenter','dragover'].forEach(ev=>drop.addEventListener(ev,e=>{ e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave','drop'].forEach(ev=>drop.addEventListener(ev,e=>{ e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop',e=>{ const f=e.dataTransfer.files[0]; if(f) handleUpdate(f); });
    file.addEventListener('change',()=>{ if(file.files[0]) handleUpdate(file.files[0]); file.value=''; });
    $u('updBackup').addEventListener('click',async()=>{
      try{ const b=await makeBackup(); downloadBytes(b.bytes,b.name); say('Копия сохранена (файлов: '+b.count+'): config.js, обои, Instagram. Файл «'+b.name+'» лежит в Загрузках.','Backup saved (files: '+b.count+'): config.js, wallpapers, Instagram. The file “'+b.name+'” is in Downloads.','ok'); }
      catch(e){ say(...(e.bi||[e.message,e.message]),'err'); }
    });
    $u('updRestore').addEventListener('click',()=>$u('restoreFile').click());
    $u('restoreFile').addEventListener('change',async()=>{
      const f=$u('restoreFile').files[0]; $u('restoreFile').value=''; if(!f) return;
      if(!confirm('Восстановить настройки из копии? Текущие настройки сохранятся отдельным файлом в папке backups.\n\nRestore settings from this backup? Current settings are kept as a separate file in the backups folder.')) return;
      try{ const r=await restore(f); say('Восстановлено файлов: '+r.n+'. Страница перезагрузится.','Restored files: '+r.n+'. The page will reload.','ok'); setTimeout(()=>location.reload(),1500); }
      catch(e){ say(...(e.bi||[e.message,e.message]),'err'); }
    });
  }
  async function handleUpdate(f){
    if(!f.name.toLowerCase().endsWith('.zip')){ say('Нужен zip-файл обновления.','A zip update file is needed.','err'); return; }
    try{
      const r=await install(f);
      if(!r) return;
      say('Обновлено до версии '+r.nv+'. Перезагрузи страницу настроек и нажми «Обновить кэш» у источников в OBS.','Updated to version '+r.nv+'. Reload this settings page and press “Refresh cache” on the OBS sources.','ok');
      $u('updStatus').innerHTML=span(['Обновлено до версии '+r.nv+'. Перезагрузи страницу.','Updated to version '+r.nv+'. Reload the page.']);
    }catch(e){ say(...(e.bi?e.bi:['Не получилось открыть файл: '+e.message,'Could not open the file: '+e.message]),'err'); }
  }
  init();
})();
