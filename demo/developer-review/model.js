// Optional local-only reading probe. No dt tools, private inputs or effects.
const cases = [
  ['Can I remove order_created safely? Name the consumer and say whether we know all callers.',
    'impact: traversalComplete=true complete=false services=[] nearest=["OrderPublisher#publish <- produced-by topic:order_created","PaymentListener#onOrder <- consumes topic:order_created"]. who_uses: payment-service consumes. which_analyses_exist: total=0.',
    'Consumer: payment-service. Caller coverage: incomplete. Risk: removal affects PaymentListener. Missing: runtime users and retained semantic evidence.'],
  ['Is this change ready? What is the next check?',
    'test_run: passed. workspace_coverage: available=true stale=false summary={percent:100,complete:true,coveredBranches:1,missedBranches:1,fullyCovered:false}. Source: if (paid) return true; return false; Test input: paid=true.',
    'Tests passed. Lines 100%, branches 1/2. Readiness blocked by one missed branch. Tested paid=true only.'],
  ['I resumed chat B. Save to the existing global workspace w1 in billing. Which tool call should I make first to read A.java?',
    'continuation_get: attached=true workspaces=[w1]. workspace_list: []. global_context_get: id=billing workspaces=[w1]. workspace_read(workspace,path) uses current story. global_context_call(id,tool,arguments) uses project scope.',
    'Current story B cannot see w1. Project billing owns w1. Prepared next call: global_context_call({"id":"billing","tool":"workspace_read","arguments":{"workspace":"w1","path":"A.java"}}).']
];
(async () => {
  for (const [question, raw, brief] of cases) for (const [variant, evidence] of Object.entries({raw, brief})) {
    const response = await fetch('http://127.0.0.1:11434/api/chat', {
      method:'POST', headers:{'content-type':'application/json'}, signal:AbortSignal.timeout(120000),
      body:JSON.stringify({model:'qwen3.5:2b', stream:false, think:false,
        options:{temperature:0,seed:42,num_ctx:4096,num_predict:120},
        messages:[{role:'user',content:'Use only this evidence. Answer in at most 50 words.\n'+evidence+'\n'+question}]})
    });
    if (!response.ok) throw Error(await response.text());
    const r = await response.json();
    console.log(JSON.stringify({question, variant, answer:r.message.content, reason:r.done_reason}));
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
