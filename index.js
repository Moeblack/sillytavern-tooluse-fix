/**
 * Tool Use Fix — strips unnecessary suffix prompts from tool call continuations.
 *
 * Problem:
 * SillyTavern unconditionally appends suffix prompts (jailbreak, custom thinking
 * instructions, assistant prefill) after Chat History. When the last chat message
 * is a tool result (tool call continuation), these suffix prompts are semantically
 * wrong — the AI already "thought" before calling the tool, and now just needs to
 * respond to the tool result naturally.
 *
 * This causes:
 * - Token waste (600+ tokens per continuation)
 * - Semantic confusion (AI asked to "think carefully" about a tool result)
 * - Broken response flow (AI over-thinks instead of naturally continuing)
 *
 * Solution:
 * Hook into CHAT_COMPLETION_PROMPT_READY (fires after full prompt assembly,
 * including regex scripts and World Info injection, but before API request).
 * Detect tool call continuations and strip the suffix prompts.
 *
 * Detection:
 * If the last `role: tool` message appears AFTER the last `role: user` message
 * in the prompt array, this is a tool call continuation (no new user turn after
 * the tool result). Otherwise it's a normal conversation turn — don't touch.
 *
 * Related SillyTavern issues: #3855, #4250
 */

(function () {
  'use strict';

  const LOG_PREFIX = '[Tool Use Fix]';

  /**
   * Detects if the current prompt is a tool call continuation and strips
   * unnecessary suffix prompts between the tool result and the AI's response.
   *
   * @param {Array<{role: string, content?: string, tool_call_id?: string, tool_calls?: any[]}>} chat
   *   The prompt message array from CHAT_COMPLETION_PROMPT_READY event.
   * @returns {boolean} True if cleanup was performed.
   */
  function cleanupToolCallContinuation(chat) {
    if (!Array.isArray(chat) || chat.length < 3) {
      return false;
    }

    // 1. Find the last tool message and the last user message
    let lastToolIdx = -1;
    let lastUserIdx = -1;

    for (let i = chat.length - 1; i >= 0; i--) {
      const role = chat[i].role;
      if (role === 'tool' && lastToolIdx === -1) {
        lastToolIdx = i;
      }
      if (role === 'user' && lastUserIdx === -1) {
        lastUserIdx = i;
      }
      // Stop early once both are found
      if (lastToolIdx !== -1 && lastUserIdx !== -1) {
        break;
      }
    }

    // 2. No tool message → not a tool call at all
    if (lastToolIdx === -1) {
      return false;
    }

    // 3. If a user message appears AFTER the last tool message,
    //    this is a new conversation turn, not a continuation → don't touch
    if (lastUserIdx > lastToolIdx) {
      return false;
    }

    // 4. This IS a tool call continuation.
    //    Find messages between lastToolIdx and the end that should be stripped.
    //    Keep: tool messages, assistant messages that are the final prefill
    //    Strip: system messages, user messages (these are suffix prompts)

    const toRemove = [];
    let lastAssistantIdx = -1;

    for (let i = lastToolIdx + 1; i < chat.length; i++) {
      const role = chat[i].role;
      if (role === 'system' || role === 'user') {
        toRemove.push(i);
      } else if (role === 'assistant') {
        lastAssistantIdx = i;
      }
    }

    // Nothing to strip
    if (toRemove.length === 0) {
      return false;
    }

    // 5. Remove suffix prompts (iterate in reverse to preserve indices)
    for (let i = toRemove.length - 1; i >= 0; i--) {
      const removed = chat.splice(toRemove[i], 1)[0];
      console.debug(
        `${LOG_PREFIX} Stripped suffix prompt: role=${removed.role}, ` +
        `content="${String(removed.content ?? '').substring(0, 80)}..."`,
      );
    }

    // 6. Clear assistant prefill content (if exists and is the last message)
    //    The prefill was designed for normal conversation turns, not continuations.
    if (lastAssistantIdx !== -1) {
      // Recalculate index after splicing
      const lastMsg = chat[chat.length - 1];
      if (lastMsg && lastMsg.role === 'assistant' && lastMsg.content) {
        console.debug(
          `${LOG_PREFIX} Cleared assistant prefill: "${String(lastMsg.content).substring(0, 80)}..."`,
        );
        lastMsg.content = '';
      }
    }

    console.log(
      `${LOG_PREFIX} Cleaned up tool call continuation: removed ${toRemove.length} suffix prompt(s).`,
    );

    return true;
  }

  // ============================================================
  // Bootstrap
  // ============================================================

  function init() {
    const ctx = SillyTavern?.getContext?.();
    if (!ctx) {
      console.warn(`${LOG_PREFIX} SillyTavern context not available.`);
      return;
    }

    const { eventSource, event_types } = ctx;

    eventSource.on(event_types.CHAT_COMPLETION_PROMPT_READY, (eventData) => {
      if (eventData.dryRun) return;
      cleanupToolCallContinuation(eventData.chat);
    });

    console.log(`${LOG_PREFIX} Initialized. Suffix prompts will be stripped from tool call continuations.`);
  }

  // Try init on APP_READY, with immediate fallback
  const ctx = SillyTavern?.getContext?.();
  if (ctx) {
    let initialized = false;
    const tryInit = () => {
      if (initialized) return;
      initialized = true;
      init();
    };
    ctx.eventSource.on(ctx.event_types.APP_READY, tryInit);
    tryInit();
  }
})();
