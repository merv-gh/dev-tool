// The setup client and disposable dt server must resolve the same custom profile.
module.exports = {
  'context-fixture': {
    includeCore: false,
    names: ['context_payload', 'result_read', 'tool_execute'],
    instructions: 'Use context_payload for calculation evidence. Inspect each result before continuing. Preserve the user’s constraints and cite only observed results.',
    ...(process.env.CONTEXT_TEST_THRESHOLD === 'default' ? { prefixes: [''] } : {}),
  },
};
