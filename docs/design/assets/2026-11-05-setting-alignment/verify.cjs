const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs=require('fs'),path=require('path');
(async()=>{const b=await chromium.launch(),p=await b.newPage({reducedMotion:'reduce'}),checks=[],errors=[];p.on('pageerror',e=>errors.push(e.message));
const ok=(v,label)=>{if(!v)throw Error(label);checks.push(label)};
const overlap=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
for(const width of [1280,1920,800,375]){await p.setViewportSize({width,height:width===1920?1080:900});await p.goto('http://127.0.0.1:4388/directions/workspace-next.html');
for(const [page,action] of [['models','model-add'],['memory','memory-add'],['skills','skill-add']]){
 await p.evaluate(id=>DailyPrototype.openSettings(id),page);
 const button=p.locator(`[data-action="settings:${action}"]`),r=await button.boundingBox(),close=await p.locator('.settings-close').boundingBox();
 ok(!overlap(r,close),'close-clear-'+page+'-'+width);
 if(width>700){const card=await p.locator('.ws-entity').first().boundingBox(),heading=await p.locator('.ws-head h1').boundingBox();
  ok(Math.abs(r.x+r.width-card.x-card.width)<=1,'right-edge-'+page+'-'+width);
  ok(Math.abs((r.y+r.height/2)-(heading.y+heading.height/2))<=2,'heading-center-'+page+'-'+width);
 }else{const heading=await p.locator('.ws-head h1').boundingBox();ok(r.y>=heading.y+heading.height,'stacked-mobile-'+page)}
 ok(await button.evaluate(e=>e.getBoundingClientRect().height>=44),'target-size-'+page+'-'+width);
 await p.screenshot({path:path.join(__dirname,`${page}-${width}.png`)});
 await button.focus();await p.keyboard.press('Enter');
 if(page==='models')ok((await p.locator('.ws-content').innerText()).includes('添加模型服务'),'model-action-'+width);
 else ok(await p.locator(page==='memory'?'[data-settings-field="memory"]':'[data-settings-field="skill-title"]').isVisible(),'action-'+page+'-'+width);
 ok(!await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth),'no-overflow-'+page+'-'+width);
}
await p.locator('[data-action="close-settings"]').click();}
ok(errors.length===0,'no-page-errors');fs.writeFileSync(path.join(__dirname,'checks.json'),JSON.stringify({checks,errors},null,2));console.log(JSON.stringify({checks:checks.length,errors}));await b.close()})().catch(e=>{console.error(e);process.exit(1)});
