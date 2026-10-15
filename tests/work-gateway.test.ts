import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import { mkdtemp, writeFile, mkdir, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CapabilityGrant, SourceDefinition, WorkContext, WorkStore } from '../src/contracts/work.js';
import { CapabilityGateway } from '../src/capabilities/gateway.js';
import { EvidenceService } from '../src/evidence/service.js';
import { LocalFilesConnector } from '../src/connectors/local-files.js';
vi.mock('node:fs/promises', async () => {
  const actual=await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  return {...actual, open:vi.fn(actual.open)};
});
const dirs: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(dirs.splice(0).map(d => rm(d, {recursive:true, force:true}))); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dailybot-gateway-')); dirs.push(root);
  await writeFile(join(root, 'note.txt'), 'meeting facts');
  const values = new Map<string, unknown>();
  const store: WorkStore = { get:<T>(k:string,id:string)=>values.get(`${k}:${id}`) as T|undefined, list:<T>(k:string)=>[...values].filter(([key])=>key.startsWith(`${k}:`)).map(([,v])=>v as T), put:(k,id,v)=>{ values.set(`${k}:${id}`, structuredClone(v)); }, transaction:fn=>fn() };
  const context: WorkContext = {ownerId:'owner', projectId:'project',runId:'run',botId:'bot',taskRevision:1,grantRefs:['grant']};
  const source: SourceDefinition = {sourceId:'source',ownerId:'owner',projectId:'project',root,active:true};
  const grant: CapabilityGrant = {grantId:'grant',ownerId:'owner',projectId:'project',botId:'bot',capabilities:['local-files.read'],sourceIds:['source'],expiresAt:'2027-01-01T00:00:00Z',revoked:false};
  const sources = (id:string)=>id === source.sourceId ? source : undefined;
  const grants = (id:string)=>id === grant.grantId ? grant : undefined;
  const now=()=>new Date('2026-10-13T00:00:00Z');
  const evidence = new EvidenceService(store,sources,grants,now);
  const files = new LocalFilesConnector(sources,evidence);
  const gateway = new CapabilityGateway({resolveContext:(id:string)=>id==='invocation'?context:undefined,source:sources,grant:grants,evidence,files,now});
  return {root,store,context,source,grant,evidence,files,gateway,sources,grants,now};
}
const input = {sourceId:'source',relativePath:'note.txt'};
describe('restricted capability gateway',()=>{
  it('captures immutable content and replays the same content identity',async()=>{
    const f=await fixture(); const a=await f.gateway.invoke('local-files.read',input,'invocation');
    const b=await f.gateway.invoke('local-files.read',input,'invocation');
    expect(a.evidenceRefs).toEqual(b.evidenceRefs);
    expect(f.evidence.read(a.evidenceRefs[0],f.context).content).toBe('meeting facts');
    await writeFile(join(f.root,'note.txt'),'changed');
    const c=await f.gateway.invoke('local-files.read',input,'invocation');
    expect(c.evidenceRefs).not.toEqual(a.evidenceRefs);
    expect(f.evidence.read(a.evidenceRefs[0],f.context).content).toBe('meeting facts');
  });
  it.each(['revoked','expired','cross-bot','cross-project','wrong-capability','wrong-source','fake'])('rejects %s grants before reading',async(mode)=>{
    const f=await fixture();
    if(mode==='revoked')f.grant.revoked=true;
    if(mode==='expired')f.grant.expiresAt='2020-01-01T00:00:00Z';
    if(mode==='cross-bot')f.grant.botId='other';
    if(mode==='cross-project')f.grant.projectId='other';
    if(mode==='wrong-capability')f.grant.capabilities=[];
    if(mode==='wrong-source')f.grant.sourceIds=[];
    if(mode==='fake')f.context.grantRefs=['unknown'];
    await expect(f.gateway.invoke('local-files.read',input,'invocation')).rejects.toThrow('Capability unavailable');
    expect(f.store.list('evidence')).toEqual([]);
  });
  it('rechecks source, grant, and owner on every evidence read and keeps revocations durable',async()=>{
    const f=await fixture(); const r=await f.gateway.invoke('local-files.read',input,'invocation'); const id=r.evidenceRefs[0];
    f.grant.revoked=true; expect(()=>f.evidence.read(id,f.context)).toThrow(); f.grant.revoked=false;
    expect(()=>f.evidence.read(id,{...f.context,ownerId:'other'})).toThrow();
    f.evidence.revokeSource('source');
    const reloaded=new EvidenceService(f.store,f.sources,f.grants,f.now);
    expect(()=>reloaded.read(id,f.context)).toThrow();
    await expect(f.files.read(input,f.context)).rejects.toThrow();
  });
  it('revokes an individual snapshot without restoring it on repeat capture',async()=>{
    const f=await fixture(); const r=await f.files.read(input,f.context);
    f.evidence.revokeEvidence(r.evidenceRefs[0]);
    await expect(f.files.read(input,f.context)).rejects.toThrow();
  });
  it.each(['../secret','/etc/passwd','a/../note.txt','a\\note.txt','note.txt\u0000',''])('rejects unsafe path %s',async(relativePath)=>{
    const f=await fixture(); await expect(f.gateway.invoke('local-files.read',{...input,relativePath},'invocation')).rejects.toThrow('Capability unavailable');
  });
  it('rejects leaf and parent symlink escapes',async()=>{
    const f=await fixture(); const outside=await mkdtemp(join(tmpdir(),'dailybot-outside-')); dirs.push(outside);
    await writeFile(join(outside,'secret'),'private'); await symlink(join(outside,'secret'),join(f.root,'leaf'));
    await symlink(outside,join(f.root,'parent'));
    for(const relativePath of ['leaf','parent/secret']) await expect(f.files.read({...input,relativePath},f.context)).rejects.toThrow();
  });
  it('rejects non-files, oversized files, and malformed UTF8',async()=>{
    const f=await fixture(); await mkdir(join(f.root,'directory')); await writeFile(join(f.root,'huge'),Buffer.alloc(1024*1024+1)); await writeFile(join(f.root,'binary'),Buffer.from([0xff]));
    for(const relativePath of ['directory','huge','binary']) await expect(f.gateway.invoke('local-files.read',{...input,relativePath},'invocation')).rejects.toThrow('Capability unavailable');
  });
  it('rejects model supplied context, unsupported tools, and missing trusted invocation',async()=>{
    const f=await fixture();
    await expect(f.gateway.invoke('local-files.read',{...input,context:f.context},'invocation')).rejects.toThrow();
    await expect(f.gateway.invoke('shell',{command:'cat secret'},'invocation')).rejects.toThrow();
    await expect(f.gateway.invoke('local-files.read',input,'unknown')).rejects.toThrow();
  });
  it('discards output if grant or trusted context changes during async work',async()=>{
    const f=await fixture();
    const files={read:async()=>{const r=await f.files.read(input,f.context); f.grant.revoked=true; return r;}};
    const gateway=new CapabilityGateway({resolveContext:()=>f.context,source:f.sources,grant:f.grants,evidence:f.evidence,files,now:f.now});
    await expect(gateway.invoke('local-files.read',input,'invocation')).rejects.toThrow();
    f.grant.revoked=false;
    const moved={read:async()=>{const r=await f.files.read(input,f.context); f.context.taskRevision++; return r;}};
    const gateway2=new CapabilityGateway({resolveContext:()=>f.context,source:f.sources,grant:f.grants,evidence:f.evidence,files:moved,now:f.now});
    await expect(gateway2.invoke('local-files.read',input,'invocation')).rejects.toThrow();
  });
  it('discards a read when the configured source root changes while opening',async()=>{
    const f=await fixture(); const other=await mkdtemp(join(tmpdir(),'dailybot-new-source-')); dirs.push(other);
    const original=(await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).open;
    vi.spyOn(fs,'open').mockImplementation(async (...args: Parameters<typeof fs.open>)=>{
      const handle=await original(...args); f.source.root=other; return handle;
    });
    await expect(f.files.read(input,f.context)).rejects.toThrow('Capability unavailable');
    expect(f.store.list('evidence')).toEqual([]);
  });
  it('rejects a parent directory swapped for a symlink after the handle opens',async()=>{
    const f=await fixture(); await mkdir(join(f.root,'folder')); await writeFile(join(f.root,'folder','note.txt'),'inside');
    const outside=await mkdtemp(join(tmpdir(),'dailybot-race-')); dirs.push(outside); await writeFile(join(outside,'note.txt'),'outside');
    const original=(await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).open;
    vi.spyOn(fs,'open').mockImplementation(async (...args: Parameters<typeof fs.open>)=>{
      const handle=await original(...args);
      await fs.rename(join(f.root,'folder'),join(f.root,'renamed')); await symlink(outside,join(f.root,'folder')); return handle;
    });
    await expect(f.files.read({...input,relativePath:'folder/note.txt'},f.context)).rejects.toThrow('Capability unavailable');
    expect(f.store.list('evidence')).toEqual([]);
  });
  it('rejects a schema-valid connector response with a forged evidence reference',async()=>{
    const f=await fixture(); const actual=await f.files.read(input,f.context);
    const files={read:async()=>({...actual,evidenceRefs:['evidence_forged']})};
    const gateway=new CapabilityGateway({resolveContext:()=>f.context,source:f.sources,grant:f.grants,evidence:f.evidence,files,now:f.now});
    await expect(gateway.invoke('local-files.read',input,'invocation')).rejects.toThrow('Capability unavailable');
  });
  it('validates connector output and hides sensitive filesystem errors',async()=>{
    const f=await fixture();
    const files={read:async()=>({value:{content:'forged'},evidenceRefs:['fake']})};
    const gateway=new CapabilityGateway({resolveContext:()=>f.context,source:f.sources,grant:f.grants,evidence:f.evidence,files,now:f.now});
    await expect(gateway.invoke('local-files.read',input,'invocation')).rejects.toThrow('Capability unavailable');
    await expect(f.gateway.invoke('local-files.read',{...input,relativePath:'missing'},'invocation')).rejects.toThrow(/^Capability unavailable$/);
  });
  it('delegates web capabilities to web dependency when configured', async () => {
    const f = await fixture();
    await expect(
      f.gateway.invoke('web.fetch', { url: 'http://example.com' }, 'inv')
    ).rejects.toThrow('Capability unavailable');
    const mockWeb = {
      invoke: vi.fn().mockResolvedValue({
        value: { title: 'Web' },
        evidenceRefs: ['web_1'],
      }),
    };
    const gateway = new CapabilityGateway({
      ...f,
      resolveContext: () => f.context,
      source: f.sources,
      grant: f.grants,
      web: mockWeb,
    });
    const res = await gateway.invoke('web.fetch', { url: 'http://example.com' }, 'inv');
    expect(res.evidenceRefs).toEqual(['web_1']);
    expect(mockWeb.invoke).toHaveBeenCalledWith('web.fetch', { url: 'http://example.com' }, 'inv');
  });
});

