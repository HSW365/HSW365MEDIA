const fs=require('fs'), vm=require('vm'), assert=require('assert'), path=require('path');
const code=fs.readFileSync(path.join(__dirname,'../app.js'),'utf8').split('/* ---------- boot ---------- */')[0];
const fields={};
const ctx=vm.createContext({window:{HSW365_APPS:[]},document:{querySelector:(s)=>fields[s],querySelectorAll:()=>[]},location:{hash:"",origin:"https://example.test"},URL,console,Date,Math,JSON,setTimeout,clearTimeout,confirm:()=>true,localStorage:{getItem:()=>null,setItem:()=>{}},assert,fields});
const checks=`
(async()=>{
state=defaults(); state.products=[{id:"p1",name:"CallTwin",description:"AI receptionist for businesses",audience:"HVAC owners",offer:"See website"}];state.activeId="p1";
const messages=[];render=()=>{};save=()=>{};toast=(s)=>messages.push(s);
let p=prod(),s=prospectSettings(p);s.target="HVAC";s.region="NJ";
const today=new Date().toISOString().slice(0,10);
const raw={business:"Example HVAC",website:"https://example.com",signalType:"Hiring",signal:"Published job opening",evidenceDate:today,evidenceUrl:"https://example.com/jobs",whyNow:"Expansion this month",contact:"Example Manager",role:"Operations",contactUrl:"https://example.com/team"};
let x=normalizeProspect(raw,p.id);
assert(prospectEligible(x));assert.strictEqual(x.verified,false);assert.strictEqual(prospectUrl("javascript:alert(1)"),"");assert.strictEqual(prospectDate("2026-02-30"),"");assert(!prospectEligible({...x,evidenceDate:"2020-01-01"}));
state.prospects=[x];A.approveProspect({dataset:{id:x.id}});assert.strictEqual(x.stage,"Research");
x.verified=x.contactVerified=true;A.approveProspect({dataset:{id:x.id}});assert.strictEqual(x.stage,"Approved");
assert(VIEWS.prospects(p).includes("Example HVAC"));assert(VIEWS.prospects(p).includes("Client acquisition"));
fields["#psStage-"+x.id]={value:"Contacted"};A.stageProspect({dataset:{id:x.id}});assert.strictEqual(x.stage,"Contacted");
A.followProspect({dataset:{id:x.id}});A.followProspect({dataset:{id:x.id}});assert.strictEqual(state.tasks.length,3);
fields["#psStage-"+x.id]={value:"Opted out"};A.stageProspect({dataset:{id:x.id}});assert.strictEqual(state.tasks.length,0);
fields["#psStage-"+x.id]={value:"Contacted"};A.stageProspect({dataset:{id:x.id}});assert.strictEqual(x.stage,"Opted out");
A.removeProspect({dataset:{id:x.id}});assert.strictEqual(state.prospects.length,1);
ai=async()=>({web:false,sources:[],data:{prospects:[{...raw,business:"Unverified"}]}});await A.researchProspects();assert.strictEqual(state.prospects.length,1);
ai=async()=>({web:true,sources:[{uri:"https://example.org/jobs",title:"Job site"}],data:{prospects:[{...raw,business:"Other HVAC",website:"https://example.org",evidenceUrl:"https://example.org/jobs"},{...raw,business:"Invented",evidenceUrl:""}]}});await A.researchProspects();assert.strictEqual(state.prospects.length,2);assert.strictEqual(state.prospects[1].stage,"Research");await A.researchProspects();assert.strictEqual(state.prospects.length,2);
console.log("PASS: UI render, evidence validation, ungrounded-research refusal, deduplication, approval, follow-up tasks, opt-out suppression and no unsafe URLs");
})()`;
vm.runInContext(code+"\nreturn "+checks.trim()+"\n})();",ctx).catch(e=>{console.error(e);process.exit(1)});
