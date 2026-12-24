// Discovery stays local and deterministic. The opt-in BM25 ranker matches words
// and discounts common terms; the default preserves historical substring scoring.
const STOP = new Set('a an and are as at be before but by can do does every for from get how i if in into is it its me my of on or our show that the their then these this through to use was we what when where which who why with without you your'.split(' '));
const cache = new Map();
// Everyday words for the direct tools. A query with one of these words lists its tools first, in this
// order, ahead of any keyword score: "query the orders table" finds pg_query, not a fixture planner.
// Extend by hand; names that are not enabled are skipped.
const INTENTS = [
  [/\b(typed inputs?|test inputs?|input builder|property[ -]based|test_inputs)\b/, ['test_inputs','which_analyses_exist']],
  [/\b(jira|tickets?)\b/,['jira_ticket','jira_search','jira_comments','jira_links','jira_prs','jira_attachment']],
  [/\b(missing library|internal librar(?:y|ies)|library_search|find artifact|submodules?|unresolved dependency|spring starters?)\b/,['library_search','library_bind','bitbucket_repos','bitbucket_files']],
  [/\b(test suggestions?|suggest (?:entrypoint |integration )?tests?|test_suggest|entry ?point tests?|generate tests?|branch test cases)\b/, ['test_suggest','test_context','test_data']],
  [/\b(scripts?|saved workflows?|saved queries|saved requests)\b/, ['script_search', 'script_list', 'script_get', 'script_run']],
  [/\b(run (all |changed |affected |diff )?tests|test runner|test_run)\b/, ['test_run', 'test_targets', 'test_context']],
  [/\b(interactive workbench|browse (contexts|tasks|services)|navigate (contexts|tasks|services)|service scripts|save (query|action))\b/,['workbench_open','workbench_save']],
  [/\b(change(d)? coverage|coverage (on|of|for) (the )?change|uncovered (lines|branches)|touched code)\b/,['workspace_coverage_plan','workspace_coverage','test_run']],
  [/\b(jenkins|ci build|build (log|status|failure|queue)|wait for (the )?build)\b/, ['jenkins_jobs','jenkins_build','jenkins_wait','jenkins_log','jenkins_tests']],
  [/\b(draft (pr|pull request)|wait for (a |the )?review|review feedback|pr checks|iterate (on )?(a |the )?(pr|pull request))\b/, ['bitbucket_pr_status','bitbucket_pr_wait','bitbucket_pr_create']],
  [/\b(context pressure|context usage|compact(ion)? (chat|context)|context (full|overflow))\b/, ['chat_context_status','chat_compaction_request']],
  [/\b(check|is \S+ (ok|up|healthy)|smoke|doctor)\b/, ['checks', 'health', 'doctor']],
  [/\b(test data|fixtures?|capture data|extract data|seed data)\b/, ['checks', 'fixture_plan', 'test_data']],
  [/\b(suites?|collections?|regression|junit)\b/, ['collection_run', 'collection_plan', 'collection_report']],
  [/\b(scenarios?)\b/, ['scenario_run', 'scenario_inventory', 'scenario_package']],
  [/\b(capture traffic|ui traffic|har|replay)\b/, ['api_browser_open', 'api_exchange_list', 'api_request_replay']],
  [/\bclick[ -]?house\b/, ['clickhouse_query', 'clickhouse_schema', 'clickhouse_databases']],
  [/\b(sql|select|postgres|pg|database|db|table|tables|rows?|column)\b/, ['pg_query', 'pg_table', 'find']],
  [/\b(deprecat\w*|migrat\w*|field trace|trace (a |the )?fields?|which fields)\b/, ['field_trace', 'pg_function', 'impact']],
  [/\b(who (uses|writes|reads)|usages?)\b/, ['pg_usage', 'who_uses']],
  [/\b(function|procedure|trigger)\b/, ['pg_function']],
  [/\b(elastic\w*|es|index|indices|documents?)\b/, ['es_search', 'find']],
  [/\b(kafka|topics?|messages?|events?)\b/, ['kafka_last', 'kafka_topic', 'kafka_lag']],
  [/\b(logs?|errors?|exceptions?|stack ?trace)\b/, ['logs_search', 'logs_trace']],
  [/\b(pr|prs|pull requests?|review|merge requests?)\b/, ['bitbucket_pr', 'bitbucket_prs', 'bitbucket_my_prs']],
  [/\b(files?|\w+\.(ya?ml|xml|properties|json|java|kt|sql|gradle|md)|config|source)\b/, ['bitbucket_file', 'bitbucket_files', 'code_read', 'code_search']],
  [/\b(repos?|repositor(y|ies)|bitbucket)\b/, ['bitbucket_repos', 'bitbucket_files', 'bitbucket_file']],
  [/\b(grep|code|class|method)\b/, ['code_search', 'code_symbols', 'code_read']],
  [/\b(health|status|down|broken)\b/, ['health', 'overview']],
  [/\b(docs?|confluence|wiki|feature|architecture)\b/, ['feature', 'docs_search', 'confluence_search']],
];
// Route precise source-path requests before broad words such as review, source or check.
// These are capability hints only; group and enabled-tool filtering still apply.
function sourceIntent(q) {
  if (/\b(resume|reopen|continue|restore|switch)\b.*\b(workspace|checkout|my project)\b/.test(q))return ['workspace_resume','workspace_list','global_context_find'];
  if (/service boundar|service inventory|service passport/.test(q))return ['service_boundaries','change_investigate'];
  if (/\b(who (consumes|produces|calls)|change impact|blast radius|before editing|affected callers)\b/.test(q))return ['change_investigate','who_uses','impact','code_symbols'];
  if (/\btrace\b.*\b(to kafka|to topic)\b/.test(q))return ['data_trace','change_investigate','where_value_flows'];
  if (/\bchanged branch coverage\b/.test(q))return ['workspace_coverage','workspace_coverage_plan','test_run'];
  const text=q.replace(/[-_]/g,' '), code=/\b(retained|snapshots?|analys(?:is|es)|joern|source|code|method|handler|parameter|argument|entrypoint|ingress)\b/.test(text);
  if(/\b(impact|affected|affect)\b/.test(text)&&/\b(services|callers|endpoints|tests)\b/.test(text))return ['impact'];
  if(code&&/\b(no|missing|prepare|index|build)\b/.test(text)&&/\b(retained analysis|analysis yet|dependency closure|library closure)\b/.test(text))return ['semantic_index','semantic_capabilities','semantic_search'];
  if(code&&/\b(state graph|state map|flow map|all (bound )?(ingress|entrypoints|entries|entry points))\b/.test(text))return ['semantic_query','semantic_index','semantic_search'];
  if(code&&(/\b(retained|snapshots?|analys(?:is|es))\b/.test(text)&&/\b(parameters?|arguments?|identifiers?|lines?)\b/.test(text)&&/\b(change|changed|before|after|compare|guards?|conditions?)\b/.test(text)||/\bparameters?\b/.test(text)&&/\barguments?\b/.test(text)||/\b(data ?flow|value flow|control flow|entry to exit|sink)\b/.test(text)||/\bpath\b/.test(text)&&/\b(parameters?|arguments?|lines?|guards?|snapshots?|return|exit|inherited)\b/.test(text)||/\b(filters?|callbacks?|loops?|guards?|inherited|abstract|extends)\b/.test(text)&&/\b(parameters?|arguments?|snapshots?|handlers?|paths?|conditions?)\b/.test(text)))return ['semantic_trace','semantic_query','semantic_index','semantic_search'];
  return [];
}
// Recognize the user's interaction goal before broad code/file/status keywords.
function workbenchIntent(q){
 const ui=/\b(workbench|clickable|click[ -]through|mouse[ -]driven|interactive|navigator|explorer)\b/.test(q)||/\bbrowse\b/.test(q)&&/\b(notes?|contexts?|tasks?|tickets?|checkouts?)\b/.test(q);
 if(ui&&!/\b(map|graph|c4|elasticsearch|kafka)\b/.test(q))return ['workbench_open','context_find','workbench_save'];
 if(/\b(save|keep|store)\b/.test(q)&&/\b(recipe|prepared|editable action|reusable|query)\b/.test(q))return ['workbench_save','context_find'];
 if(/\b(branch|checkout)\b/.test(q)&&/\b(feature|switch|another|different|separate|preserve|uncommitted)\b/.test(q))return ['workspace_branch','workspace_list','workspace_branches','context_find'];
 if(/\b(deployment|consul|instances?|replicas?)\b/.test(q)&&/\b(status|check|health|inspect|where)\b/.test(q))return ['consul_service','context_run'];
 if(/\b(note[ s]*folder|existing context|task memory|ticket|investigation notes)\b/.test(q)||/\b[a-z][a-z0-9]{1,15}-[0-9]+\b/.test(q)&&!/\b(service|repository|table|topic|database)\b/.test(q))return ['context_find','context_get'];
 return [];
}
function studioIntent(q){
 if(/\b(tla_path|feature (?:path|coverage)|process diagram)\b/.test(q)||/\btla\b/.test(q)&&/\b(diagrams?|visuali[sz]\w*|process|effects?|paths?|flow)\b/.test(q))return ['tla_path','logic_model'];
 if((/\b(testcontainers?|leases?)\b/.test(q)&&/\b(tests?|workspace|integration|postgres|kafka|dependenc(?:y|ies))\b/.test(q))||/\b(warm|reuse|reusing|shared)\b/.test(q)&&/\b(dependenc(?:y|ies)|containers?)\b/.test(q))return ['workflow_plan','test_context','workspace_read','test_targets','test_run'];
 if(/\b(overnight|unattended|autonomous|task harness|task desk|background research)\b/.test(q))return ['task_run_catalog','task_run_start','task_run_list','task_run_status','task_run_control'];
 if(/\b(self.reflection|repo.model|repository behavior|code.backed|source.backed|workspace push lifecycle)\b/.test(q)||/\b(tla|finite model|formal model)\b/.test(q)&&/\b(joern|repository|repo|source|workspace|lifecycle)\b/.test(q))return ['repo_model','logic_model'];
 if(/\b(tla|tlc|model checking|finite model|formal verification)\b/.test(q))return ['logic_model'];
 if(/\b(gradle|dependencies|dependency versions?)\b/.test(q)&&/\b(repositories|repos|upgrade|bump|inventory|versions?)\b/.test(q))return ['gradle_inventory','gradle_bump'];
 if(/\b(editor|terminal|vscode|monaco)\b/.test(q))return ['workspace_editor','workspace_terminal'];
 if(/\b(another chat|across chats|between chats|new chat|cleared|lost context|continue task|resume task)\b/.test(q))return ['continuation_find','continuation_attach','continuation_briefing'];
 if(/\b(parallel|orchestrat\w*|loop|later model)\b/.test(q)&&!/\b(joern|java streams|control flow|inherited|source path)\b/.test(q))return ['automation_flow_save','automation_flow_start','automation_flow_status'];
 if(/\b(name|named|readable|slug)\b/.test(q)&&/\b(view|show|dashboard)\b/.test(q))return ['named_view'];
 return [];
}
function intents(query, names) {
  const q = String(query || '').toLowerCase();
  const ticket=/\b(jira|jql|tickets?)\b/.test(q)||/\b[A-Z][A-Z0-9_]*-\d+\b/.test(query);
  const jira=ticket?[/\b(attachment|attachments|screenshots?)\b/.test(q)?'jira_attachment':
    /\bcomments?\b/.test(q)?'jira_comments':/\b(prs?|pull requests?)\b/.test(q)?'jira_prs':
    /\blinks?\b/.test(q)?'jira_links':/\b(find|search|jql|tickets)\b/.test(q)?'jira_search':'jira_ticket']:[];
  // Ticket IDs are also task-memory and branch names. An explicit Jira read
  // takes priority, while a bare key still opens the existing task first.
  const explicit=/\b(jira|jql)\b/.test(q)||ticket&&!/\b(notes?|folder|checkouts?|branch|memory|workspace|context)\b/.test(q)&&
    /\b(read|show|open|description|comments?|attachments?|screenshots?|prs?|pull requests?|links?|search|find|tickets)\b/.test(q);
  const local=[...studioIntent(q),...sourceIntent(q),...workbenchIntent(q)];
  const out = (explicit?[...jira,...local]:[...local,...jira]).filter((name,i,all)=>names.has(name)&&all.indexOf(name)===i);
  for (const [re, tools] of INTENTS) if (re.test(q)) for (const name of tools) if (names.has(name) && !out.includes(name)) out.push(name);
  return out;
}
function terms(text) {
  return String(text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu)?.filter(w => !STOP.has(w)).map(w => w.length > 4 && w.endsWith('ies') ? w.slice(0, -3) + 'y' : w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w) || [];
}
// Keep the historical scoring byte-for-byte in behavior for existing installs.
function legacyRank(tools, query, group) {
  const words = query.toLowerCase().split(/[\s_:-]+/).filter(Boolean);
  return tools.filter(t => !group || t.group === group).map(t => { const name = t.name.toLowerCase(), text = `${name.replace(/_/g, ' ')} ${t.group} ${t.description}`.toLowerCase(); return { t, score: (name === query.toLowerCase() ? 1000 : 0) + words.reduce((n, w) => n + (text.includes(w) ? 20 : 0) + (name.includes(w) ? 3 : 0), 0) }; }).filter(x => x.score > 0).sort((a, b) => b.score - a.score || a.t.name.localeCompare(b.t.name));
}
function search(tools, query, group, ranker = 'bm25') {
  const activeNames = new Set(tools.map(t => t.name));
  for (const name of cache.keys()) if (!activeNames.has(name)) cache.delete(name);
  const selected = tools.filter(t => !group || t.group === group);
  const words = [...new Set(terms(query))];
  const docs = selected.map(t => {
    let saved = cache.get(t.name);
    if (!saved || saved.description !== t.description || saved.group !== t.group) {
      const text = terms(`${t.name} ${t.group} ${t.description}`), frequencies = new Map();
      for (const word of text) frequencies.set(word, (frequencies.get(word) || 0) + 1);
      saved = { description: t.description, group: t.group, frequencies, length: text.length }; cache.set(t.name, saved);
    }
    return { t, ...saved };
  });
  const df = new Map(words.map(w => [w, docs.filter(d => d.frequencies.has(w)).length]));
  const avgLength = docs.reduce((n, d) => n + d.length, 0) / (docs.length || 1);
  const matches = ranker === 'legacy' ? legacyRank(tools, query, group) : docs.map(d => {
    const exact = d.t.name.toLowerCase() === query.trim().toLowerCase();
    let score = exact ? 1000 : 0;
    for (const word of words) {
      const tf = d.frequencies.get(word) || 0;
      if (!tf) continue;
      const frequency = df.get(word), idf = Math.log(1 + (docs.length - frequency + .5) / (frequency + .5));
      score += idf * (tf * 2.2) / (tf + 1.2 * (.25 + .75 * d.length / (avgLength || 1)));
    }
    return { t: d.t, score };
  }).filter(x => x.score > 0).sort((a, b) => b.score - a.score || a.t.name.localeCompare(b.t.name));
  const exactName = selected.find(t => t.name.toLowerCase() === String(query).trim().toLowerCase())?.name;
  const first = [...(exactName ? [exactName] : []), ...intents(query, new Set(selected.map(t => t.name))).filter(n => n !== exactName)];
  if (first.length) {
    const rest = matches.filter(m => !first.includes(m.t.name)), top = Math.max(0, ...matches.map(m => m.score));
    matches.splice(0, matches.length, ...first.map((name, i) => ({ t: selected.find(t => t.name === name), score: Math.max(top, 1) + first.length - i })), ...rest);
  }
  const matched = words.filter(w => df.get(w) > 0), unmatched = words.filter(w => !df.get(w));
  const bounded = xs => xs.slice(0, 12).map(w => w.slice(0, 80));
  return { matches, lexical: { mode: 'normalized-keywords', ranker, matchedTerms: bounded(matched), unmatchedTerms: bounded(unmatched), truncated: matched.length > 12 || unmatched.length > 12 || words.some(w => w.length > 80) } };
}
const rank = (...args) => search(...args).matches;
module.exports = { rank, search, legacyRank, terms };
