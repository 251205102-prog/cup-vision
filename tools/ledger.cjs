'use strict';
const fs=require('node:fs'),path=require('node:path');
const {createHmac}=require('node:crypto');
const uuid=s=>typeof s==='string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
function privatePath(file){
 if(process.platform!=='linux'||!path.isAbsolute(file)||fs.realpathSync(path.dirname(file))!==path.dirname(file))
   throw Error('private Linux path required');
 const base=fs.statSync(path.dirname(file));
 if(base.uid!==process.getuid()||base.mode&0o077)throw Error('unsafe directory');
 // In WSL, never accept a Windows drive that merely emulates POSIX permissions.
 if(![0xef53,0x794c7630,0x01021994].includes(fs.statfsSync(path.dirname(file)).type))
   throw Error('unsupported filesystem');
}
function use(file,flags,fn){
 privatePath(file);
 const fd=fs.openSync(file,flags|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK,0o600);
 try{
   const stat=fs.fstatSync(fd);
   if(!stat.isFile()||stat.nlink!==1||stat.uid!==process.getuid()||stat.mode&0o077)
     throw Error('unsafe file');
   return fn(fd);
 }finally{fs.closeSync(fd);}
}
const read=file=>use(file,fs.constants.O_RDONLY,fd=>fs.readFileSync(fd,'utf8'));
const write=(file,data,flags)=>use(file,fs.constants.O_WRONLY|flags,fd=>{
 fs.writeFileSync(fd,data);
 fs.fsyncSync(fd);
});
function syncDir(file){
 const fd=fs.openSync(path.dirname(file),fs.constants.O_DIRECTORY);
 try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
// The independent checkpoint must not be rolled back with the ledger or DB.
// Deliberately stop on a crash between writes, never reconstruct a missing head.
function ledger(file,key,project,anchor,init=false){
 if(!/^[a-f0-9]{64}$/.test(key||'')||!project||!anchor||path.dirname(file)===path.dirname(anchor))
   throw Error('ledger configuration');
 const mac=s=>createHmac('sha256',Buffer.from(key,'hex')).update('cv2|'+project+'|'+s).digest('hex');
 const create=fs.constants.O_CREAT|fs.constants.O_EXCL;
 const genesis=mac('empty');
 if(init){
   write(file,'',create);syncDir(file);
   write(anchor,genesis+'\n',create);syncDir(anchor);
 }
 function load(){
   const data=read(file),rows=new Map();
   let head=genesis;
   if(data&&!data.endsWith('\n'))throw Error('partial ledger');
   for(const line of data.split('\n').slice(0,-1)){
     const [date,ref,tag,sig,...extra]=line.split(' ');
     if(extra.length||!uuid(ref)||rows.has(ref)||sig!==mac(head+' '+date+' '+ref+' '+tag))
       throw Error('invalid ledger');
     rows.set(ref,tag);head=sig;
   }
   if(read(anchor)!==head+'\n')throw Error('checkpoint mismatch');
   return {rows,head};
 }
 load();
 return {
   record(ref,user){
     if(!uuid(ref)||!uuid(user))throw Error('invalid job');
     const {rows,head}=load(),tag=mac(user);
     if(rows.has(ref)){
       if(rows.get(ref)!==tag)throw Error('ledger mismatch');
       return;
     }
     const row=[new Date().toISOString().slice(0,10),ref,tag].join(' ');
     const next=mac(head+' '+row);
     write(file,row+' '+next+'\n',fs.constants.O_APPEND);
     write(anchor+'.new',next+'\n',create);
     fs.renameSync(anchor+'.new',anchor);syncDir(anchor);
     load();
   },
   matcher(){
     const {rows}=load(),refByTag=new Map();
     if(!rows.size)throw Error('no checkpointed erasures');
     for(const [ref,tag] of rows)refByTag.set(tag,[...(refByTag.get(tag)||[]),ref]);
     // A request number in an audit entry can survive independently of a player UUID.
     // Its retention can be legitimate. Require a manual review either way.
     return user=>[...new Set([...(refByTag.get(mac(user))||[]),...(rows.has(user)?[user]:[])])];
   },
   check(users){const match=this.matcher();return [...new Set(users.flatMap(match))];}
 };
}
module.exports={read,ledger,uuid};
