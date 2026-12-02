/**
 * aiAugmentGraph.js — AI Augmentation Graph (LangGraph)
 * ──────────────────────────────────────────────────────
 * Orchestrates confidence-gated AI augmentation for a single test case.
 * Each test case passes through this graph which evaluates algorithmic outputs
 * and conditionally invokes AI when confidence is low.
 *
 * Validates: Requirements 1.2, 1.3, 1.4, 1.6, 2.1, 2.2, 3.1, 4.1, 5.1
 */

'use strict';

const { StateGraph, Annotation, END } = require('@langchain/langgraph');

// ─── State Schema ─────────────────────────────────────────────────────────────

/**
 * State that flows through the AI augmentation graph.
 * Uses LangGraph Annotation.Root for typed state with reducers.
 */
const AiAugmentState = Annotation.Root({
  // Input (immutable through the graph)
  testCase: Annotation({ reducer: (_, v) => v }),
  endpoint: Annotation({ reducer: (_, v) => v }),
  responseChain: Annotation({ reducer: (_, v) => v }),
  config: Annotation({ reducer: (_, v) => v }),

  // Algorithmic outputs (set before graph entry)
  algorithmicMethod: Annotation({ reducer: (_, v) => v }),
  algorithmicBody: Annotation({ reducer: (_, v) => v }),
  algorithmicAssertions: Annotation({ reducer: (_, v) => v }),
  algorithmicPathParams: Annotation({ reducer: (_, v) => v }),

  // AI-augmented outputs (set by graph nodes)
  classification: Annotation({ reducer: (_, v) => v, default: () => null }),
  finalMethod: Annotation({ reducer: (_, v) => v }),
  finalBody: Annotation({ reducer: (_, v) => v }),
  finalAssertions: Annotation({ reducer: (_, v) => v }),
  finalPathParams: Annotation({ reducer: (_, v) => v }),

  // Confidence scores (for observability)
  confidenceScores: Annotation({ reducer: (_, v) => v, default: () => ({}) }),

  // AI call metadata — accumulates across nodes
  aiCallsMade: Annotation({ reducer: (prev, v) => [...(prev || []), ...v], default: () => [] })
});

// ─── Route Constants ──────────────────────────────────────────────────────────

const INVOKE_AI = 'invoke_ai';
const SKIP = 'skip';

// ─── Graph Factory ────────────────────────────────────────────────────────────

/**
 * Creates the AI augmentation graph.
 *
 * @param {object} deps - Dependencies
 * @param {object} deps.confidenceGate - { computeConfidence(algorithmicOutput, context, threshold) }
 * @param {object} deps.aiLayer - AI layer with classifyTest, inferMethod, generateBody, inferAssertions, resolvePathParam
 * @param {object} [deps.config] - Config object with ai.confidenceThreshold (default 0.6)
 * @returns {object} Compiled LangGraph StateGraph with invoke(state) method
 */
function createAiAugmentGraph(deps) {
  const { confidenceGate, aiLayer, config } = deps;
  const threshold = (config && config.ai && config.ai.confidenceThreshold) || 0.6;

  // ─── Node Implementations ────────────────────────────────────────────

  /**
   * classifyNode — Classifies the test case using AI.
   * Always runs as the first step in the graph.
   */
  async function classifyNode(state) {
    try {
      const result = await aiLayer.classifyTest({
        title: state.testCase && state.testCase.title,
        steps: state.testCase && state.testCase.steps,
        expectedResult: state.testCase && state.testCase.expectedResult,
        endpoint: state.endpoint && state.endpoint.path,
        module: state.testCase && state.testCase.module
      });

      return {
        classification: result || null,
        aiCallsMade: ['classifyTest']
      };
    } catch (_err) {
      // Graceful degradation: classification failure is non-fatal
      return {
        classification: null,
        aiCallsMade: ['classifyTest:failed']
      };
    }
  }

  /**
   * methodGateNode — Evaluates method confidence and routes accordingly.
   * If confidence is low, returns route to AI. Otherwise, copies algorithmic output to final.
   */
  function methodGateNode(state) {
    const context = {
      title: state.testCase && state.testCase.title,
      steps: state.testCase && state.testCase.steps,
      endpoint: state.endpoint && state.endpoint.path
    };

    const result = confidenceGate.computeConfidence(
      state.algorithmicMethod,
      context,
      threshold
    );

    const updatedScores = { ...state.confidenceScores, method: result.score };

    if (result.shouldInvokeAi) {
      return {
        confidenceScores: updatedScores
      };
    }

    // High confidence — use algorithmic output directly
    return {
      finalMethod: state.algorithmicMethod,
      confidenceScores: updatedScores
    };
  }

  /**
   * methodGateRouter — Returns route string based on confidence.
   */
  function methodGateRouter(state) {
    const context = {
      title: state.testCase && state.testCase.title,
      steps: state.testCase && state.testCase.steps,
      endpoint: state.endpoint && state.endpoint.path
    };

    const result = confidenceGate.computeConfidence(
      state.algorithmicMethod,
      context,
      threshold
    );

    return result.shouldInvokeAi ? INVOKE_AI : SKIP;
  }

  /**
   * inferMethodNode — Calls aiLayer.inferMethod() for AI method inference.
   * On failure, falls back to algorithmic method (graceful degradation).
   */
  async function inferMethodNode(state) {
    try {
      const result = await aiLayer.inferMethod({
        endpoint: state.endpoint && state.endpoint.path,
        title: state.testCase && state.testCase.title,
        steps: state.testCase && state.testCase.steps,
        expectedResult: state.testCase && state.testCase.expectedResult,
        testData: state.testCase && state.testCase.testData
      });

      if (result && typeof result === 'string' && ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(result.toUpperCase())) {
        return {
          finalMethod: result.toUpperCase(),
          aiCallsMade: ['inferMethod']
        };
      }

      // Invalid AI result — graceful degradation
      return {
        finalMethod: state.algorithmicMethod,
        aiCallsMade: ['inferMethod:invalid']
      };
    } catch (_err) {
      // AI failure — graceful degradation
      return {
        finalMethod: state.algorithmicMethod,
        aiCallsMade: ['inferMethod:failed']
      };
    }
  }

  /**
   * bodyGateNode — Evaluates body confidence and routes accordingly.
   */
  function bodyGateNode(state) {
    const context = {
      title: state.testCase && state.testCase.title,
      steps: state.testCase && state.testCase.steps,
      endpoint: state.endpoint && state.endpoint.path
    };

    const result = confidenceGate.computeConfidence(
      state.algorithmicBody,
      context,
      threshold
    );

    const updatedScores = { ...state.confidenceScores, body: result.score };

    if (result.shouldInvokeAi) {
      return {
        confidenceScores: updatedScores
      };
    }

    return {
      finalBody: state.algorithmicBody,
      confidenceScores: updatedScores
    };
  }

  /**
   * bodyGateRouter — Returns route string based on body confidence.
   */
  function bodyGateRouter(state) {
    const context = {
      title: state.testCase && state.testCase.title,
      steps: state.testCase && state.testCase.steps,
      endpoint: state.endpoint && state.endpoint.path
    };

    const result = confidenceGate.computeConfidence(
      state.algorithmicBody,
      context,
      threshold
    );

    return result.shouldInvokeAi ? INVOKE_AI : SKIP;
  }

  /**
   * generateBodyNode — Calls aiLayer.generateBody() for AI body generation.
   */
  async function generateBodyNode(state) {
    try {
      const result = await aiLayer.generateBody({
        endpoint: state.endpoint && state.endpoint.path,
        title: state.testCase && state.testCase.title,
        method: state.finalMethod || (state.algorithmicMethod && state.algorithmicMethod.value),
        responseChain: state.responseChain,
        classification: state.classification
      });

      if (result && typeof result === 'object' && result !== null && !Array.isArray(result)) {
        return {
          finalBody: result,
          aiCallsMade: ['generateBody']
        };
      }

      // Invalid AI result — graceful degradation
      return {
        finalBody: state.algorithmicBody,
        aiCallsMade: ['generateBody:invalid']
      };
    } catch (_err) {
      return {
        finalBody: state.algorithmicBody,
        aiCallsMade: ['generateBody:failed']
      };
    }
  }

  /**
   * assertionGateNode — Evaluates assertion confidence and routes accordingly.
   */
  function assertionGateNode(state) {
    const context = {
      title: state.testCase && state.testCase.title,
      steps: state.testCase && state.testCase.steps,
      endpoint: state.endpoint && state.endpoint.path
    };

    const result = confidenceGate.computeConfidence(
      state.algorithmicAssertions,
      context,
      threshold
    );

    const updatedScores = { ...state.confidenceScores, assertions: result.score };

    if (result.shouldInvokeAi) {
      return {
        confidenceScores: updatedScores
      };
    }

    return {
      finalAssertions: state.algorithmicAssertions,
      confidenceScores: updatedScores
    };
  }

  /**
   * assertionGateRouter — Returns route string based on assertion confidence.
   */
  function assertionGateRouter(state) {
    const context = {
      title: state.testCase && state.testCase.title,
      steps: state.testCase && state.testCase.steps,
      endpoint: state.endpoint && state.endpoint.path
    };

    const result = confidenceGate.computeConfidence(
      state.algorithmicAssertions,
      context,
      threshold
    );

    return result.shouldInvokeAi ? INVOKE_AI : SKIP;
  }

  /**
   * inferAssertionsNode — Calls aiLayer.inferAssertions() for AI assertion inference.
   */
  async function inferAssertionsNode(state) {
    try {
      const result = await aiLayer.inferAssertions({
        endpoint: state.endpoint && state.endpoint.path,
        method: state.finalMethod || (state.algorithmicMethod && state.algorithmicMethod.value),
        title: state.testCase && state.testCase.title,
        expectedResult: state.testCase && state.testCase.expectedResult
      });

      if (result && Array.isArray(result) && result.length > 0) {
        return {
          finalAssertions: result,
          aiCallsMade: ['inferAssertions']
        };
      }

      // Invalid AI result — graceful degradation
      return {
        finalAssertions: state.algorithmicAssertions,
        aiCallsMade: ['inferAssertions:invalid']
      };
    } catch (_err) {
      return {
        finalAssertions: state.algorithmicAssertions,
        aiCallsMade: ['inferAssertions:failed']
      };
    }
  }

  /**
   * paramGateNode — Evaluates path param confidence and routes accordingly.
   */
  function paramGateNode(state) {
    const context = {
      title: state.testCase && state.testCase.title,
      steps: state.testCase && state.testCase.steps,
      endpoint: state.endpoint && state.endpoint.path
    };

    const result = confidenceGate.computeConfidence(
      state.algorithmicPathParams,
      context,
      threshold
    );

    const updatedScores = { ...state.confidenceScores, pathParams: result.score };

    if (result.shouldInvokeAi) {
      return {
        confidenceScores: updatedScores
      };
    }

    return {
      finalPathParams: state.algorithmicPathParams,
      confidenceScores: updatedScores
    };
  }

  /**
   * paramGateRouter — Returns route string based on path param confidence.
   */
  function paramGateRouter(state) {
    const context = {
      title: state.testCase && state.testCase.title,
      steps: state.testCase && state.testCase.steps,
      endpoint: state.endpoint && state.endpoint.path
    };

    const result = confidenceGate.computeConfidence(
      state.algorithmicPathParams,
      context,
      threshold
    );

    return result.shouldInvokeAi ? INVOKE_AI : SKIP;
  }

  /**
   * resolveParamsNode — Calls aiLayer.resolvePathParam() for AI path resolution.
   */
  async function resolveParamsNode(state) {
    try {
      const result = await aiLayer.resolvePathParam({
        endpoint: state.endpoint && state.endpoint.path,
        paramName: state.algorithmicPathParams && state.algorithmicPathParams.paramName,
        fixtureIds: state.testCase && state.testCase.fixtureIds,
        chainIds: state.responseChain && state.responseChain.resourceIds
      });

      if (result && typeof result === 'string' && result.length > 0) {
        return {
          finalPathParams: result,
          aiCallsMade: ['resolvePathParam']
        };
      }

      // Invalid AI result — graceful degradation
      return {
        finalPathParams: state.algorithmicPathParams,
        aiCallsMade: ['resolvePathParam:invalid']
      };
    } catch (_err) {
      return {
        finalPathParams: state.algorithmicPathParams,
        aiCallsMade: ['resolvePathParam:failed']
      };
    }
  }

  // ─── Build the Graph ─────────────────────────────────────────────────

  const graph = new StateGraph(AiAugmentState);

  // Add all nodes
  graph.addNode('classifyNode', classifyNode);
  graph.addNode('methodGateNode', methodGateNode);
  graph.addNode('inferMethodNode', inferMethodNode);
  graph.addNode('bodyGateNode', bodyGateNode);
  graph.addNode('generateBodyNode', generateBodyNode);
  graph.addNode('assertionGateNode', assertionGateNode);
  graph.addNode('inferAssertionsNode', inferAssertionsNode);
  graph.addNode('paramGateNode', paramGateNode);
  graph.addNode('resolveParamsNode', resolveParamsNode);

  // Set entry point
  graph.setEntryPoint('classifyNode');

  // Wire edges: classify → methodGate (always)
  graph.addEdge('classifyNode', 'methodGateNode');

  // methodGate → conditional: invoke_ai → inferMethodNode, skip → bodyGateNode
  graph.addConditionalEdges('methodGateNode', methodGateRouter, {
    [INVOKE_AI]: 'inferMethodNode',
    [SKIP]: 'bodyGateNode'
  });

  // inferMethodNode → bodyGateNode (always)
  graph.addEdge('inferMethodNode', 'bodyGateNode');

  // bodyGate → conditional: invoke_ai → generateBodyNode, skip → assertionGateNode
  graph.addConditionalEdges('bodyGateNode', bodyGateRouter, {
    [INVOKE_AI]: 'generateBodyNode',
    [SKIP]: 'assertionGateNode'
  });

  // generateBodyNode → assertionGateNode (always)
  graph.addEdge('generateBodyNode', 'assertionGateNode');

  // assertionGate → conditional: invoke_ai → inferAssertionsNode, skip → paramGateNode
  graph.addConditionalEdges('assertionGateNode', assertionGateRouter, {
    [INVOKE_AI]: 'inferAssertionsNode',
    [SKIP]: 'paramGateNode'
  });

  // inferAssertionsNode → paramGateNode (always)
  graph.addEdge('inferAssertionsNode', 'paramGateNode');

  // paramGate → conditional: invoke_ai → resolveParamsNode, skip → END
  graph.addConditionalEdges('paramGateNode', paramGateRouter, {
    [INVOKE_AI]: 'resolveParamsNode',
    [SKIP]: END
  });

  // resolveParamsNode → END (always)
  graph.addEdge('resolveParamsNode', END);

  // Compile and return the graph
  return graph.compile();
}

module.exports = {
  AiAugmentState,
  createAiAugmentGraph
};
