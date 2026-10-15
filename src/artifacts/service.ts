import { createHash, randomUUID } from 'node:crypto';
import { constants, lstatSync, realpathSync } from 'node:fs';
import { mkdir, realpath, lstat, open, rename, readdir } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import type { ArtifactRecord, ArtifactRepository, EvidencePort, WorkContext } from '../contracts/work.js';
interface Manifest { version:1; record:ArtifactRecord; context:WorkContext }
export interface ArtifactRecovery {recovered:string[];rejected:{artifactId:string;reason:string}[]}
const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
const idPattern=/^artifact-[a-f0-9]{64}$/;
export class ArtifactService {
  private readonly root:string;
  private rootIdentity?:string;
  private serial:Promise<unknown>=Promise.resolve();
  constructor(private readonly deps:{root:string;repository:ArtifactRepository;evidence:EvidencePort;now?:()=>Date}){const path=resolve(deps.root);this.root=process.platform==='darwin'?path.replace(/^\/(var|tmp)(?=\/|$)/,'/private/$1'):path;}
  private async ready():Promise<void>{
    // Reject symlinks in the configured root's ancestry, rather than accepting a redirected root.
    let part=this.root;while(true){try{if((await lstat(part)).isSymbolicLink())throw Error('Symlink artifact root');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}const parent=dirname(part);if(parent===part)break;part=parent;}
    await mkdir(this.root,{recursive:true});if(await realpath(this.root)!==this.root)throw Error('Artifact root escape');
    const identity=this.snapshot();if(this.rootIdentity!==undefined&&identity!==this.rootIdentity)throw Error('Artifact root changed');this.rootIdentity=identity;
  }
  private snapshot():string {
    const identities:string[]=[];let part=this.root;
    while(true){const stat=lstatSync(part);if(stat.isSymbolicLink()||!stat.isDirectory())throw Error('Artifact root changed or symlink');identities.push(`${part}:${stat.dev}:${stat.ino}`);const parent=dirname(part);if(parent===part)break;part=parent;}
    if(realpathSync(this.root)!==this.root)throw Error('Artifact root escape');return identities.join('|');
  }
  private assertRoot():void{if(this.snapshot()!==this.rootIdentity)throw Error('Artifact root changed');}
  async flush():Promise<void>{await this.serial;}
  private filename(id:string,suffix='.md'):string{if(!idPattern.test(id))throw Error('Invalid artifact ID');return join(this.root,id+suffix);}
  private identity(context:WorkContext,hash:string,evidenceRefs:string[]):string{return 'artifact-'+digest(JSON.stringify([context.ownerId,context.projectId,context.runId,context.taskRevision,context.botId,[...context.grantRefs].sort(),hash,evidenceRefs]));}
  private context(context:WorkContext):void{
    for(const key of ['ownerId','projectId','runId','botId'] as const)if(typeof context[key]!=='string'||!context[key].trim())throw Error('Invalid artifact context');
    if(!Number.isSafeInteger(context.taskRevision)||context.taskRevision<1||!Array.isArray(context.grantRefs)||context.grantRefs.some(x=>typeof x!=='string'))throw Error('Invalid artifact revision/grants');
  }
  private evidence(refs:string[],context:WorkContext):void{
    if(!Array.isArray(refs)||refs.some(id=>typeof id!=='string'||!id.trim()))throw Error('Invalid evidence refs');
    for(const id of refs){const e=this.deps.evidence.read(id,context);if(e.revoked||e.evidenceId!==id||e.ownerId!==context.ownerId||e.projectId!==context.projectId)throw Error('Evidence revoked or context mismatch');}
  }
  private async readSafe(path:string):Promise<string>{
    this.assertRoot();
    const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const limit=8*1024*1024,stat=await handle.stat();if(!stat.isFile())throw Error('Artifact is not regular file');if(stat.size>limit)throw Error('Artifact exceeds size limit');
      const chunks:Buffer[]=[];let total=0;
      while(true){const buffer=Buffer.alloc(Math.min(65536,limit+1-total));const {bytesRead}=await handle.read(buffer,0,buffer.length,null);if(!bytesRead)break;total+=bytesRead;if(total>limit)throw Error('Artifact exceeds size limit');chunks.push(buffer.subarray(0,bytesRead));}
      this.assertRoot();return Buffer.concat(chunks).toString('utf8');
    }finally{await handle.close();}
  }
  private async atomic(path:string,content:string):Promise<void>{
    this.assertRoot();const tmp=path+'.'+randomUUID()+'.tmp';const handle=await open(tmp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
    try{await handle.writeFile(content,'utf8');await handle.sync();}finally{await handle.close();}
    this.assertRoot();await rename(tmp,path);this.assertRoot();const dir=await open(this.root,constants.O_RDONLY);try{await dir.sync();}finally{await dir.close();}
  }
  private async verify(record:ArtifactRecord):Promise<void>{
    if(record.path!==this.filename(record.artifactId))throw Error('Artifact path mismatch');
    if(!/^[a-f0-9]{64}$/.test(record.hash)||digest(await this.readSafe(record.path))!==record.hash)throw Error('Artifact hash mismatch');
  }
  private async manifest(id:string):Promise<Manifest>{
    const parsed:unknown=JSON.parse(await this.readSafe(this.filename(id,'.manifest.json')));
    if(!parsed||typeof parsed!=='object')throw Error('Invalid artifact manifest');
    const m=parsed as Manifest;if(m.version!==1||!m.record||!m.context)throw Error('Invalid artifact manifest');this.context(m.context);
    const r=m.record;
    if(r.artifactId!==id||r.runId!==m.context.runId||r.revision!==m.context.taskRevision||r.ownerId!==m.context.ownerId||r.projectId!==m.context.projectId||!Array.isArray(r.evidenceRefs)||r.evidenceRefs.some(x=>typeof x!=='string')||this.identity(m.context,r.hash,r.evidenceRefs)!==id||typeof r.createdAt!=='string'||!Number.isFinite(Date.parse(r.createdAt)))throw Error('Manifest identity mismatch');
    await this.verify(r);return m;
  }
  private exclusive<T>(fn:()=>Promise<T>):Promise<T>{const next=this.serial.then(fn,fn);this.serial=next.catch(()=>{});return next;}
  async publish(context:WorkContext,content:string,evidenceRefs:string[]):Promise<ArtifactRecord>{
    return this.exclusive(async()=>{
      await this.ready();this.context(context);if(typeof content!=='string'||!content.trim())throw Error('Artifact content required');
      const refs=[...new Set(evidenceRefs)].sort();this.evidence(refs,context);
      const hash=digest(content),id=this.identity(context,hash,refs);const existing=this.deps.repository.get(id);
      if(existing){const m=await this.manifest(id);if(JSON.stringify(m.record)!==JSON.stringify(existing))throw Error('Immutable artifact mismatch');await this.verify(existing);this.evidence(existing.evidenceRefs,context);this.assertRoot();this.deps.repository.commit(existing);return existing;}
      let manifest:Manifest;
      try{manifest=await this.manifest(id);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
        const record:ArtifactRecord={artifactId:id,runId:context.runId,revision:context.taskRevision,ownerId:context.ownerId,projectId:context.projectId,path:this.filename(id),hash,evidenceRefs:refs,createdAt:(this.deps.now??(()=>new Date()))().toISOString()};
        // Persist the recovery intent first. A manifest without its complete file is never committed.
        manifest={version:1,record,context:structuredClone(context)};await this.atomic(this.filename(id,'.manifest.json'),JSON.stringify(manifest));await this.atomic(record.path,content);
      }
      await this.verify(manifest.record);this.evidence(refs,context);this.assertRoot();this.deps.repository.commit(manifest.record);return manifest.record;
    });
  }
  async inspect(artifactId:string):Promise<ArtifactRecord>{await this.ready();this.filename(artifactId);const record=this.deps.repository.get(artifactId);if(!record)throw Error('Artifact not registered');const m=await this.manifest(artifactId);if(JSON.stringify(record)!==JSON.stringify(m.record))throw Error('Immutable artifact mismatch');await this.verify(record);this.evidence(record.evidenceRefs,m.context);this.assertRoot();return structuredClone(record);}
  async recover():Promise<ArtifactRecovery>{return this.exclusive(async()=>{
    await this.ready();const result:ArtifactRecovery={recovered:[],rejected:[]};
    for(const file of (await readdir(this.root)).sort()){
      if(!/^artifact-[a-f0-9]{64}\.manifest\.json$/.test(file))continue;const id=file.slice(0,-'.manifest.json'.length);
      try{const m=await this.manifest(id);const existing=this.deps.repository.get(id);if(existing){if(JSON.stringify(existing)!==JSON.stringify(m.record))throw Error('Immutable artifact mismatch');continue;}
        this.evidence(m.record.evidenceRefs,m.context);this.assertRoot();this.deps.repository.commit(m.record);result.recovered.push(id);
      }catch(error){result.rejected.push({artifactId:id,reason:error instanceof Error?error.message:String(error)});}
    }
    return result;
  });}
}
