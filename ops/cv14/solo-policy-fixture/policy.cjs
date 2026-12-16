'use strict';
// Mock-only policy evaluator. An independently trusted collector is mandatory;
// never feed PR-supplied review/CI records, configuration or wall clock into this module.
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const literal=/^tests\/fixtures\/cv14\/[a-z0-9][a-z0-9_-]{0,60}\.(?:json|txt)$/;
const MAX_AGE=6*60*60*1000;
const result=reason=>({decision:reason?'BLOCK':'PASS_MOCK_POLICY',reason:reason??null,mergeAuthorized:false});
function evaluate({pr,review,ci,inventory,target},trusted) {
 if(!plain(trusted)||!Number.isSafeInteger(trusted.now)||!sha(trusted.base)||!sha(trusted.head)
   ||!Number.isSafeInteger(trusted.appId)||trusted.appId<1||!digest(trusted.workflowDigest)
   ||typeof trusted.reviewer!=='string'||!trusted.reviewer) return result('INVALID_CONTEXT');
 if(target!=='staging-control'||!plain(pr)||pr.repository!=='251205102-prog/cup-vision'
   ||pr.baseRef!==target||pr.baseSha!==trusted.base||pr.headSha!==trusted.head||trusted.base===trusted.head
   ||typeof pr.author!=='string'||!pr.author||pr.author===trusted.reviewer) return result('WRONG_OR_STALE_PR');
 if(!plain(inventory)||inventory.complete!==true||inventory.secrets!==0||
   !Array.isArray(inventory.files)||inventory.files.length<1||inventory.files.length>16) return result('INVALID_INVENTORY');
 const paths=new Set();
 for(const f of inventory.files) {
   if(!plain(f)||typeof f.path!=='string'||!literal.test(f.path)||paths.has(f.path)
     ||!['added','modified'].includes(f.change)||Object.hasOwn(f,'previousPath')
     ||f.mode!=='100644'||f.type!=='blob'||!sha(f.blob)||!Number.isSafeInteger(f.size)
     ||f.size<1||f.size>65536) return result('UNSAFE_CHANGE');
   paths.add(f.path);
 }
 const now=trusted.now;
 const fresh=e=>Number.isSafeInteger(e.at)&&e.at<=now&&now-e.at<=MAX_AGE;
 const bound=e=>plain(e)&&e.head===trusted.head&&e.base===trusted.base&&fresh(e);
 if(!bound(review)||review.principal!==trusted.reviewer||review.verdict!=='PASS'||review.independent!==true
   ||review.secrets!==0) return result('REVIEW_REQUIRED');
 if(!bound(ci)||ci.appId!==trusted.appId||ci.workflowDigest!==trusted.workflowDigest
   ||ci.checkName!=='cv14-staging-control-premerge'||ci.result!=='success'||ci.secrets!==0
   ||ci.event!=='pull_request'||!Number.isSafeInteger(ci.runId)||ci.runId<1) return result('CI_REQUIRED');
 return result();
}
module.exports={evaluate};
