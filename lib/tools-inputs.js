// The projection and any declaration lookups must belong to the same generation.
function run(args) {
  const analysis = require('./semantic-code').load(args.analysis);
  let listingSource = false;
  if (analysis.language === 'java') {
    try {
      const enabled = require('./tools').enabled(require('./config').getTools());
      const permissions = analysis.workspace ? ['code_read', 'workspace_read'] : ['code_read'];
      listingSource = permissions.every(name => {
        require('./access').checkTool(name);
        return enabled({ name, group: 'code' });
      });
    } catch { /* Readers without source access can still use the projection. */ }
  }
  return require('./semantic-query').query({ ...args, operation: 'inputs', listingSource }, [{ ...analysis, ports: [] }]);
}

module.exports = {
  name: 'test_inputs', group: 'semantic', origin: 'built-in', strictInput: true,
  description: 'Build typed property-based test inputs for a Java or JavaScript method from retained Joern parameters and guards. Start with analysis (which_analyses_exist) and method. Returns ordered JSON argument arrays, field types and boundary values. Enumerates every combination in small finite domains, otherwise samples by seed. Set types for unknown JS fields and values to focus a test. Does not run the method or measure coverage.',
  required: ['analysis', 'method'],
  input: {
    analysis: {type:'string',minLength:1,description:'Exact retained Joern analysis ID from semantic_index or which_analyses_exist.'},
    method: {type:'string',minLength:1,maxLength:1000,description:'Exact method name, e.g. quote, or its Joern fullName.'},
    nodeId: {type:'string',minLength:1,description:'Pick one overload by copying its nodeId from candidates.'},
    limit: {type:'integer',minimum:1,maximum:1024,default:128,description:'Maximum number of distinct argument tuples.'},
    offset: {type:'string',pattern:'^(0|[1-9][0-9]*)$',maxLength:4096,description:'Pass "0" to enumerate even large domains in order. Repeat with nextOffset until null. Omit for automatic sampling.'},
    seed: {type:'integer',minimum:0,maximum:4294967295,default:42,description:'Reuse to replay a sample, change to explore other combinations.'},
    maxSize: {type:'integer',minimum:0,maximum:4,default:2,description:'Maximum length of each array, list or set.'},
    includeNulls: {type:'boolean',default:false,description:'Include null for references and JS values, including collection elements.'},
    types: {type:'object',maxProperties:64,additionalProperties:{type:'string',minLength:1,maxLength:200},
      description:'Type hints keyed by parameter or field path. Example {"order.items":"List<Item>","order.items[].qty":"int","tags":"Set<String>"}.'},
    values: {type:'object',maxProperties:64,additionalProperties:{type:'array',minItems:1,maxItems:64,items:{anyOf:[{type:'string',maxLength:256},{type:'number'},{type:'boolean'}]}},
      description:'Replace a scalar domain, e.g. {"order.qty":[0,1,10],"tags[]":["vip","trial"]}. Use includeNulls to add null.'}
  },
  run
};
