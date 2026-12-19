// Run: node tests/url-matching.test.js  (stubs the service-worker globals; no browser needed)
const fs=require('fs'),vm=require('vm');
function load(cfg){
  const self={}; const ctx={self,URL,chrome:{tabs:{onCreated:{addListener(){}},onUpdated:{addListener(){}},onRemoved:{addListener(){}}},windows:{}},
    importScripts(){ if(!cfg) throw new Error('missing'); self.TENANT_NAMES=cfg; }};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(__dirname+'/../extension/background.js','utf8')+';this.f=isOfficeDocUrl',ctx);
  return ctx.f;
}
const cases=[
 ['https://contoso.sharepoint.com/:w:/s/x/abc',true],
 ['https://contoso-my.sharepoint.com/:x:/g/personal/a/b',true],
 ['https://CONTOSO.sharepoint.com/_layouts/15/Doc.aspx?sourcedoc=1',true],
 ['https://evil.sharepoint.com/:w:/s/x/abc',false],
 ['https://contoso.sharepoint.com.evil.com/:w:/s/x',false],
 ['https://evilcontoso.sharepoint.com/:w:/s/x',false],
 ['https://contoso.sharepoint.com/_layouts/15/download.aspx?sourcedoc=1',false],
 ['https://forms.cloud.microsoft/r/abc',false],
 ['https://excel.cloud.microsoft/open',true],
 ['https://onedrive.live.com/edit?id=1',true]];
let bad=0;
for(const [cfg,label] of [[['contoso'],'tenant=contoso'],[null,'no config'],[[],'empty list'],[['','.','a.b','*','-'],'malformed entries']]){
  const f=load(cfg); console.log('--',label);
  for(const [u,exp] of cases){ const want = (cfg&&cfg[0]==='contoso')? exp : (u.includes('sharepoint')?false:exp); const got=f(u); if(got!==want){bad++;console.log('FAIL',u,got)} }
}
console.log(bad? 'FAILURES '+bad : 'all ok');
