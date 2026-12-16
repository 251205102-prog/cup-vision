const {test}=require('node:test');
const a=require('node:assert/strict');
const {evaluate}=require('./policy.cjs');
const h='3'.repeat(40),b='4'.repeat(40),w='5'.repeat(64);
const now=1700000000000;
const trusted={now,base:b,head:h,reviewer:'reviewer2',appId:42,workflowDigest:w};
const actor={at:now-1,base:b,head:h,secrets:0};
const sample=()=>({target:'staging-control',pr:{repository:'251205102-prog/cup-vision',baseRef:'staging-control',baseSha:b,headSha:h,author:'owner'},
 inventory:{complete:true,secrets:0,files:[{path:'tests/fixtures/cv14/one.json',mode:'100644',type:'blob',change:'added',blob:h,size:123}]},
 review:{...actor,principal:'reviewer2',verdict:'PASS',independent:true},ci:{...actor,appId:42,workflowDigest:w,checkName:'cv14-staging-control-premerge',event:'pull_request',result:'success',runId:1}});
test('exact data-only fixture passes mock policy but never authorizes merge',()=>a.deepEqual(evaluate(sample(),trusted),{decision:'PASS_MOCK_POLICY',reason:null,mergeAuthorized:false}));
for(const path of ['.github/workflows/change.yml','ops/cv14/deploy.yml','tests/fixtures/cv14/.env','tests/fixtures/cv14/fake.cjs','tests/fixtures/cv14/../secrets.txt','tests/fixtures/cv14/a.json\n']){
 test('reject unsafe path '+JSON.stringify(path),()=>{let d=sample();d.inventory.files[0].path=path;a.equal(evaluate(d,trusted).reason,'UNSAFE_CHANGE')});
}
for(const patch of [{change:'renamed',previousPath:'old'},{mode:'160000',type:'commit'},{mode:'120000'},{mode:'100755'}]){
 test('reject unsafe mode/change '+JSON.stringify(patch),()=>{let d=sample();Object.assign(d.inventory.files[0],patch);a.equal(evaluate(d,trusted).reason,'UNSAFE_CHANGE')});
}
test('reject stale/incomplete/wrong-source/self review/credentials',()=>{
 for(const edit of [d=>d.pr.baseSha=h,d=>d.ci.at=1,d=>d.review.head=b,d=>d.review.at=now+1,d=>d.pr.author='reviewer2',d=>d.ci.appId=5,d=>d.ci.workflowDigest='1'.repeat(64),d=>d.inventory.complete=false,d=>d.inventory.secrets=1,d=>d.ci.secrets=1,d=>d.review.secrets=1]){
  let d=sample();edit(d);a.equal(evaluate(d,trusted).decision,'BLOCK');
 }
});
