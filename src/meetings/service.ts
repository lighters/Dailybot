import type { EvidencePort, MeetingExtraction, WorkContext } from '../contracts/work.js';
function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Expected object');
  const obj = value as Record<string, unknown>;
  if (Object.keys(obj).some(k => !keys.includes(k)) || keys.some(k => !(k in obj))) throw Error('Invalid schema fields');
  return obj;
}
function text(value: unknown): string { if(typeof value !== 'string' || !value.trim()) throw Error('Expected nonempty text'); return value; }
function strings(value: unknown): string[] { if(!Array.isArray(value)) throw Error('Expected array'); return value.map(text); }
function list(value: unknown): unknown[] { if(!Array.isArray(value)) throw Error('Expected array'); return value; }
function nullable(value: unknown): string|null { return value === null ? null : text(value); }
function normalized(value:string):string{return value.normalize('NFKC').replace(/\s+/g,' ').trim();}
const escaped=(value:string)=>value.replace(/[\\`*_{}\[\]<>#]/g,'\\$&').replace(/[\r\n]+/g,' ');
export class MeetingService {
  constructor(private readonly deps: {evidence: EvidencePort}) {}
  validate(input:unknown, context:WorkContext):MeetingExtraction {
    const obj=object(input,['title','timezone','summary','actions','conflicts','uncertainties']);
    const timezone=text(obj.timezone);
    try { new Intl.DateTimeFormat('en',{timeZone:timezone}).format(); } catch { throw Error('Invalid IANA timezone'); }
    const source=(refs:unknown, required:boolean):{refs:string[],content:string[]}=>{
      const ids=strings(refs);if(required && ids.length===0)throw Error('Evidence required');
      return {refs:ids,content:ids.map(id=>{const e=this.deps.evidence.read(id,context);if(e.evidenceId!==id || e.revoked || e.ownerId!==context.ownerId || e.projectId!==context.projectId)throw Error('Evidence context mismatch or revoked');return normalized(e.content);})};
    };
    const grounded=(claim:string,content:string[])=>{if(!content.some(c=>c.includes(normalized(claim))))throw Error('Unsupported evidence content');};
    return {
      title:text(obj.title),timezone,
      summary:list(obj.summary).map(item=>{const v=object(item,['text','kind','evidenceRefs']);if(v.kind!=='fact' && v.kind!=='suggestion')throw Error('Invalid item kind');const claim=text(v.text);const s=source(v.evidenceRefs,v.kind==='fact');if(v.kind==='fact')grounded(claim,s.content);return {text:claim,kind:v.kind,evidenceRefs:s.refs};}),
      actions:list(obj.actions).map(item=>{
        const v=object(item,['text','owner','dueAt','originalDue','evidenceRefs','uncertainties']);const claim=text(v.text);const s=source(v.evidenceRefs,true);grounded(claim,s.content);
        const owner=nullable(v.owner),dueAt=nullable(v.dueAt),originalDue=nullable(v.originalDue);const uncertainties=strings(v.uncertainties);
        if(owner!==null)grounded(owner,s.content);else if(!uncertainties.includes('责任人待核'))uncertainties.push('责任人待核');
        if(originalDue!==null)grounded(originalDue,s.content);
        if(dueAt!==null){
          if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(dueAt)||!Number.isFinite(Date.parse(dueAt))||originalDue===null)throw Error('Zoned ISO dueAt and originalDue required');
          // Conservative extraction: require the complete timestamp rather than inventing a clock.
          if(originalDue!==dueAt)throw Error('Exact original ISO timestamp required');
          grounded(dueAt,s.content);
          const date=dueAt.slice(0,10),[year,month,day]=date.split('-').map(Number);
          if(new Date(Date.UTC(year,month-1,day)).toISOString().slice(0,10)!==date)throw Error('Invalid calendar date');
          const parts=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date(dueAt));
          const part=(type:string)=>parts.find(p=>p.type===type)?.value;
          const local=`${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}:${part('second')}`;
          if(local!==dueAt.slice(0,19))throw Error('Due timestamp conflicts with timezone');
        }else if(!uncertainties.includes('期限待核'))uncertainties.push('期限待核');
        return {text:claim,owner,dueAt,originalDue,evidenceRefs:s.refs,uncertainties};
      }),
      conflicts:list(obj.conflicts).map(item=>{const v=object(item,['text','evidenceRefs']);const s=source(v.evidenceRefs,true),claim=text(v.text);for(const part of claim.split(/\s+\/\s+/))grounded(part,s.content);return {text:claim,evidenceRefs:s.refs};}),
      uncertainties:strings(obj.uncertainties)
    };
  }
  render(input:unknown,context:WorkContext):string {
    const m=this.validate(input,context),refs=(ids:string[])=>ids.length?` [来源: ${ids.map(escaped).join(', ')}]`:'';
    return [`# ${escaped(m.title)}`,`时区：${escaped(m.timezone)}`,'','## 摘要',...m.summary.map(i=>`- ${i.kind==='suggestion'?'建议':'事实'}：${escaped(i.text)}${refs(i.evidenceRefs)}`),'','## 行动项草稿',...m.actions.map(a=>`- ${escaped(a.text)}；责任人：${escaped(a.owner??'待核')}；期限：${escaped(a.dueAt??'待核')}；原始期限：${escaped(a.originalDue??'未提供')}${refs(a.evidenceRefs)}${a.uncertainties.length?`；${a.uncertainties.map(escaped).join('；')}`:''}`),'','## 冲突（待核）',...m.conflicts.map(c=>`- 待核：${escaped(c.text)}${refs(c.evidenceRefs)}`),'','## 不确定事项',...m.uncertainties.map(u=>`- ${escaped(u)}`),''].join('\n');
  }
}
