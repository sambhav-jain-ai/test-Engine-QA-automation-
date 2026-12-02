/**
 * postExecutionGraph.js — Post-Execution LangGraph State Machine
 * ───────────────────────────────────────────────────────────────
 * Handles post-execution concerns: error recovery (4xx → algorithmic fix → AI fix)
 * and response chain extraction (2xx → algorithmic extract → AI extract).
 *
 * Validates: Requirements 7.1, 7.3, 9.1, 9.4, 9.5
 */

'use strict';

const { StateGraph, Annotation, END } = require('@langchain/langgraph');

// ─── State Schema ─────────────────────────────────────────────────────────────

/**
 * State schema for the Post-Execution Graph.
 * Tracks the execution result, routing decisions, and outputs.
 */
const PostExecutionState = Annotation.Root({
  // Input
  result: Annotation({ reducer: (_, v) => v }),         // Test execution result { status, body, headers }
  endpoint: Annotation({ reducer: (_, v) => v }),       // Endpoint path
  method: Annotation({ reducer: (_, v) => v }),         // HTTP method used
  requestBody: Annotation({ reducer: (_, v) => v }),    // Original request body
  responseChain: Annotation({ reducer: (_, v) => v }),  // Current Response_Chain state

  // Outputs
  correctedBody: Annotation({ reducer: (_, v) => v, default: () => null }),        // Fixed body for retry (or null)
  extractedValues: Annotation({ reducer: (_, v) => v, default: () => null }),       // AI-extracted chain values (or null)
  shouldRetry: Annotation({ reducer: (_, v) => v, default: () => false }),          // Whether to retry with corrected body
  algorithmicFixResult: Annotation({ reducer: (_, v) => v, default: () => null }), // Result from algorithmic fix attempt

  // Metadata
  aiCallsMade: Annotation({ reducer: (prev, v) => [...(prev || []), ...v], default: () => [] })
});

// ─── Graph Nodes ──────────────────────────────────────────────────────────────

/**
 * checkErrorNode — Examines result.status and routes accordingly.
 * - 4xx → "has_error" → algorithmicFixNode
 * - 2xx → "success" → extractChainNode
 * - Otherwise (5xx, etc.) → "end" → END
 */
function createCheckErrorNode() {
  return function checkErrorNode(state) {
    // Node simply passes state through; routing is handled by conditional edges
    return {};
  };
}

/**
 * Routing function for checkErrorNode conditional edges.
 */
function checkErrorRoute(state) {
  const status = state.result && state.result.status;
  if (status >= 400 && status <= 499) {
    return 'has_error';
  }
  if (status >= 200 && status <= 299) {
    return 'success';
  }
  return 'end';
}

/**
 * algorithmicFixNode — Calls deps.algorithmicFix() to attempt correction.
 * Sets correctedBody and shouldRetry if fix is found.
 */
function createAlgorithmicFixNode(deps) {
  return async function algorithmicFixNode(state) {
    const { result, requestBody, endpoint, method } = state;
    const corrected = await deps.algorithmicFix(result, requestBody, endpoint, method);

    if (corrected != null) {
      return {
        algorithmicFixResult: corrected,
        correctedBody: corrected,
        shouldRetry: true
      };
    }

    return {
      algorithmicFixResult: null
    };
  };
}

/**
 * Routing function for algorithmicFixNode conditional edges.
 */
function algorithmicFixRoute(state) {
  if (state.correctedBody != null) {
    return 'fixed';
  }
  return 'needs_ai';
}

/**
 * aiFixNode — Calls aiLayer.analyzeErrorForCorrection() for AI-powered fix.
 * Only reached when algorithmicFix returns null.
 */
function createAiFixNode(deps) {
  return async function aiFixNode(state) {
    const { result, requestBody, endpoint, method } = state;

    try {
      const aiResult = await deps.aiLayer.analyzeErrorForCorrection({
        status: result.status,
        errorBody: result.body,
        requestBody,
        endpoint,
        method
      });

      if (aiResult && aiResult.data) {
        return {
          correctedBody: aiResult.data,
          shouldRetry: true,
          aiCallsMade: [{ feature: 'errorRecovery', endpoint, success: true }]
        };
      }

      return {
        correctedBody: null,
        shouldRetry: false,
        aiCallsMade: [{ feature: 'errorRecovery', endpoint, success: false }]
      };
    } catch (err) {
      return {
        correctedBody: null,
        shouldRetry: false,
        aiCallsMade: [{ feature: 'errorRecovery', endpoint, success: false, error: err.message }]
      };
    }
  };
}

/**
 * extractChainNode — Calls deps.algorithmicExtract() to extract chain values.
 * Routes based on whether all standard tokens were found.
 */
function createExtractChainNode(deps) {
  return async function extractChainNode(state) {
    const { result, responseChain } = state;
    const extractResult = await deps.algorithmicExtract(result.body, responseChain);

    return {
      extractedValues: extractResult.values || null,
      algorithmicFixResult: extractResult
    };
  };
}

/**
 * Routing function for extractChainNode conditional edges.
 */
function extractChainRoute(state) {
  const extractResult = state.algorithmicFixResult;
  if (extractResult && extractResult.complete) {
    return 'complete';
  }
  return 'needs_ai';
}

/**
 * aiExtractNode — Calls aiLayer.extractChainValues() for AI-powered extraction.
 * Only reached when algorithmic extraction is incomplete.
 */
function createAiExtractNode(deps) {
  return async function aiExtractNode(state) {
    const { result, endpoint, responseChain } = state;

    try {
      const aiResult = await deps.aiLayer.extractChainValues({
        responseBody: result.body,
        endpoint,
        currentChain: responseChain
      });

      if (aiResult && aiResult.data) {
        return {
          extractedValues: aiResult.data,
          aiCallsMade: [{ feature: 'chainExtraction', endpoint, success: true }]
        };
      }

      return {
        extractedValues: null,
        aiCallsMade: [{ feature: 'chainExtraction', endpoint, success: false }]
      };
    } catch (err) {
      return {
        extractedValues: null,
        aiCallsMade: [{ feature: 'chainExtraction', endpoint, success: false, error: err.message }]
      };
    }
  };
}

// ─── Graph Builder ────────────────────────────────────────────────────────────

/**
 * Creates the Post-Execution Graph for error recovery and chain extraction.
 *
 * @param {object} deps - Dependencies
 * @param {object} deps.aiLayer - AI Layer instance with analyzeErrorForCorrection() and extractChainValues()
 * @param {function} deps.algorithmicFix - (result, requestBody, endpoint, method) → correctedBody or null
 * @param {function} deps.algorithmicExtract - (responseBody, responseChain) → { complete: boolean, values: object }
 * @returns {CompiledGraph} LangGraph compiled graph with invoke(state) method
 */
function createPostExecutionGraph(deps) {
  const { aiLayer, algorithmicFix, algorithmicExtract } = deps;

  const graph = new StateGraph(PostExecutionState);

  // Add nodes
  graph.addNode('checkError', createCheckErrorNode());
  graph.addNode('algorithmicFix', createAlgorithmicFixNode({ algorithmicFix }));
  graph.addNode('aiFix', createAiFixNode({ aiLayer }));
  graph.addNode('extractChain', createExtractChainNode({ algorithmicExtract }));
  graph.addNode('aiExtract', createAiExtractNode({ aiLayer }));

  // Set entry point
  graph.setEntryPoint('checkError');

  // Conditional edges from checkError
  graph.addConditionalEdges('checkError', checkErrorRoute, {
    has_error: 'algorithmicFix',
    success: 'extractChain',
    end: END
  });

  // Conditional edges from algorithmicFix
  graph.addConditionalEdges('algorithmicFix', algorithmicFixRoute, {
    fixed: END,
    needs_ai: 'aiFix'
  });

  // aiFix always goes to END
  graph.addEdge('aiFix', END);

  // Conditional edges from extractChain
  graph.addConditionalEdges('extractChain', extractChainRoute, {
    complete: END,
    needs_ai: 'aiExtract'
  });

  // aiExtract always goes to END
  graph.addEdge('aiExtract', END);

  return graph.compile();
}

module.exports = {
  createPostExecutionGraph,
  PostExecutionState,
  // Export internals for testing
  checkErrorRoute,
  algorithmicFixRoute,
  extractChainRoute,
  createCheckErrorNode,
  createAlgorithmicFixNode,
  createAiFixNode,
  createExtractChainNode,
  createAiExtractNode
};
