/**
 * Tool Use Fix — fixes SillyTavern's tool calling UX issues.
 *
 * 1. Strips suffix prompts from tool call continuations
 *    (CHAT_COMPLETION_PROMPT_READY)
 *
 * 2. "Basket" model via extra.display_text: merges tool call fragments
 *    into a single visual message WITHOUT modifying mes or deleting messages.
 *    - chat array stays intact (API sees proper tool calling message sequence)
 *    - display_text on the basket message shows merged content
 *    - CSS hides tool invocation + continuation messages
 *
 * Works with any tool calling extension. Reads extra.mcp_images (written
 * by MCP Client) for image URLs.
 *
 * Related SillyTavern issues: #3855, #4250
 */

(function () {
  'use strict';

  var LOG_PREFIX = '[Tool Use Fix]';
  var BASKET_FLAG = 'tooluse_basket';

  // ============================================================
  // 1. Suffix prompt cleanup (CHAT_COMPLETION_PROMPT_READY)
  // ============================================================

  function cleanupToolCallContinuation(chat) {
    if (!Array.isArray(chat) || chat.length < 2) return false;

    var i = chat.length - 1;
    if (i >= 0 && chat[i].role === 'assistant') i--;

    var suffixIndices = [];
    while (i >= 0 && (chat[i].role === 'system' || chat[i].role === 'user')) {
      suffixIndices.push(i);
      i--;
    }

    if (i < 0 || chat[i].role !== 'tool') return false;
    if (suffixIndices.length === 0) return false;

    for (var j = 0; j < suffixIndices.length; j++) {
      var removed = chat.splice(suffixIndices[j], 1)[0];
      console.debug(LOG_PREFIX + ' Stripped: role=' + removed.role +
        ', content="' + String(removed.content || '').substring(0, 60) + '..."');
    }

    var lastMsg = chat[chat.length - 1];
    if (lastMsg && lastMsg.role === 'assistant' && lastMsg.content) {
      console.debug(LOG_PREFIX + ' Cleared prefill.');
      lastMsg.content = '';
    }

    console.log(LOG_PREFIX + ' Cleaned up: removed ' + suffixIndices.length + ' suffix prompt(s).');
    return true;
  }

  // ============================================================
  // 2. Basket model via display_text
  // ============================================================

  /**
   * Find the basket: the assistant message right before the tool invocation.
   * If AI's empty response was deleted by ST, create one.
   */
  function findOrCreateBasket(ctx, toolInvIdx) {
    var chat = ctx.chat;

    // First: look for an EXISTING basket in the same turn (reuse it)
    for (var i = toolInvIdx - 1; i >= 0; i--) {
      if (chat[i].is_user) break; // Different turn
      if (chat[i].extra && chat[i].extra[BASKET_FLAG]) {
        return { idx: i, msg: chat[i] };
      }
    }

    // Second: no existing basket, find the nearest assistant message
    for (var i = toolInvIdx - 1; i >= 0; i--) {
      var msg = chat[i];
      if (msg.is_user) break; // Different turn
      if (!msg.is_system && !msg.is_user) {
        // Found an assistant message — promote to basket
        if (!msg.extra) msg.extra = {};
        msg.extra[BASKET_FLAG] = true;
        return { idx: i, msg: msg };
      }
    }

    // No assistant message found (AI's empty response was deleted).
    // Create one right before the tool invocation.
    var newMsg = {
      name: getLiveName2(ctx) || 'Assistant',
      is_user: false,
      is_system: false,
      mes: '',
      extra: {},
    };
    newMsg.extra[BASKET_FLAG] = true;

    // Insert before the tool invocation
    chat.splice(toolInvIdx, 0, newMsg);
    ctx.addOneMessage(newMsg, { forceId: toolInvIdx });

    console.log(LOG_PREFIX + ' Created basket message at #' + toolInvIdx);
    return { idx: toolInvIdx, msg: newMsg };
  }

  /**
   * Build the display_text for the basket by combining:
   * basket's original mes + all tool blocks + images + continuation texts
   */
  function rebuildBasketDisplay(ctx, basketIdx) {
    var chat = ctx.chat;
    var basket = chat[basketIdx];
    if (!basket || !basket.extra || !basket.extra[BASKET_FLAG]) return;

    // Fix basket name: if it's "SillyTavern System" or empty, use the character name
    var liveName = getLiveName2(ctx);
    if (liveName && (!basket.name || basket.name === 'SillyTavern System')) {
      basket.name = liveName;
    }

    // Snapshot basket's own original mes (before any continuation was merged in)
    if (basket.extra.original_mes === undefined) {
      basket.extra.original_mes = basket.mes || '';
    }
    var originalMes = (basket.extra.original_mes || '').trim();

    // Collect display parts (tool blocks + images + text) AND plain text parts separately
    var parts = [];
    var textParts = [];

    if (originalMes) {
      parts.push(originalMes);
      textParts.push(originalMes);
    }

    // Walk forward from basket, collecting tool invocations and continuations
    var $ = window.$;
    for (var i = basketIdx + 1; i < chat.length; i++) {
      var msg = chat[i];

      // Stop at user message (next turn)
      if (msg.is_user) break;

      // Tool invocation message
      if (msg.is_system && msg.extra && msg.extra.tool_invocations) {
        var invocations = msg.extra.tool_invocations || [];
        var imageUrls = msg.extra.mcp_images || [];

        // Build details block for each invocation
        for (var t = 0; t < invocations.length; t++) {
          var inv = invocations[t];
          var toolName = inv.displayName || inv.name || 'unknown';
          var params = typeof inv.parameters === 'string'
            ? inv.parameters
            : JSON.stringify(inv.parameters || {}, null, 2);
          var result = typeof inv.result === 'string'
            ? inv.result
            : JSON.stringify(inv.result || '', null, 2);

          parts.push(
            '<details><summary>▶ Tool: ' + escapeHtml(toolName) + '</summary>\n' +
            '<pre><code>' + escapeHtml(params) + '</code></pre>\n' +
            'Result: ' + escapeHtml(result) + '\n' +
            '</details>'
          );
        }

        // Images outside the details block (directly visible)
        for (var u = 0; u < imageUrls.length; u++) {
          parts.push('![image](' + imageUrls[u] + ')');
        }

        // Hide this message in DOM
        var toolEl = $('#chat .mes[mesid="' + i + '"]');
        if (toolEl.length) toolEl.attr('data-tooluse-hidden', 'true');

        continue;
      }

      // Continuation (assistant message after tool invocation)
      // NOTE: we read msg.mes but NEVER clear it — keeps rebuild idempotent
      if (!msg.is_system && !msg.is_user) {
        var contText = (msg.mes || '').trim();
        if (contText && contText !== '...') {
          parts.push(contText);
          textParts.push(contText);
        }

        // Hide this message in DOM
        var contEl = $('#chat .mes[mesid="' + i + '"]');
        if (contEl.length) contEl.attr('data-tooluse-hidden', 'true');

        continue;
      }
    }

    // Write plain text into basket.mes so the editor shows real content
    basket.mes = textParts.join('\n\n');

    // Set display_text on the basket (includes tool blocks + images + text)
    basket.extra.display_text = parts.join('\n\n');

    // Update basket DOM using ST's updateMessageBlock (runs messageFormatting)
    if (ctx.updateMessageBlock) {
      ctx.updateMessageBlock(basketIdx, basket);
    } else {
      // Fallback: manual DOM update
      var basketEl = $('#chat .mes[mesid="' + basketIdx + '"]');
      if (basketEl.length) {
        var mesText = basketEl.find('.mes_text');
        if (mesText.length) {
          // Basic rendering: escape HTML but handle markdown images
          var html = escapeHtml(basket.extra.display_text)
            .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<p><img src="$2" alt="$1" style="max-width:100%;border-radius:8px;margin-top:8px;"></p>')
            .replace(/&lt;details&gt;/g, '<details>')
            .replace(/&lt;\/details&gt;/g, '</details>')
            .replace(/&lt;summary&gt;/g, '<summary>')
            .replace(/&lt;\/summary&gt;/g, '</summary>')
            .replace(/&lt;pre&gt;&lt;code&gt;/g, '<pre><code>')
            .replace(/&lt;\/code&gt;&lt;\/pre&gt;/g, '</code></pre>')
            .replace(/\n/g, '<br>');
          mesText.html(html);
        }
      }
    }

    // Update basket header name in DOM (updateMessageBlock only touches .mes_text)
    if ($) {
      var nameEl = $('#chat .mes[mesid="' + basketIdx + '"]');
      if (nameEl.length) {
        nameEl.find('.ch_name .name_text').text(basket.name);
        nameEl.attr('ch_name', basket.name);
      }
    }

    // Keep DOM flags + swipe proxy UI in sync with the current last message
    updateBasketSwipeProxyUi(ctx, basketIdx);
  }

  /**
   * TOOL_CALLS_RENDERED: tool invocation message is rendered.
   * Find/create basket, rebuild display.
   */
  function onToolCallsRendered(ctx) {
    var chat = ctx.chat;

    // Find the latest tool invocation message
    var toolIdx = -1;
    for (var i = chat.length - 1; i >= 0; i--) {
      if (chat[i].is_system && chat[i].extra && chat[i].extra.tool_invocations) {
        toolIdx = i;
        break;
      }
    }
    if (toolIdx === -1) return;

    // Find or create basket
    var basket = findOrCreateBasket(ctx, toolIdx);

    // Rebuild display
    rebuildBasketDisplay(ctx, basket.idx);

    // Save
    if (ctx.saveChat) ctx.saveChat();

    console.log(LOG_PREFIX + ' Basket updated with tool call at #' + toolIdx);
  }

  /**
   * CHARACTER_MESSAGE_RENDERED: continuation message is rendered.
   * If there's an active basket, rebuild display to include continuation.
   */
  function onCharacterMessageRendered(ctx, messageId) {
    var chat = ctx.chat;
    if (!chat || messageId < 0 || messageId >= chat.length) return;

    var msg = chat[messageId];
    if (!msg || msg.is_user || msg.is_system) return;

    // Don't process if this IS the basket
    if (msg.extra && msg.extra[BASKET_FLAG]) return;

    // Find active basket in this turn
    var basketIdx = -1;
    for (var i = messageId - 1; i >= 0; i--) {
      if (chat[i].is_user) break;
      if (chat[i].extra && chat[i].extra[BASKET_FLAG]) {
        basketIdx = i;
        break;
      }
    }

    if (basketIdx === -1) return; // No basket, normal message

    // Rebuild basket display to include this continuation
    rebuildBasketDisplay(ctx, basketIdx);

    // Save
    if (ctx.saveChat) ctx.saveChat();

    console.log(LOG_PREFIX + ' Basket updated with continuation #' + messageId);
  }

  function onMessageSwiped(ctx, messageId) {
    var chat = ctx.chat;
    if (!Array.isArray(chat) || chat.length === 0) return;

    var id = (typeof messageId === 'number' && !isNaN(messageId)) ? messageId : (chat.length - 1);
    id = Math.min(Math.max(id, 0), chat.length - 1);

    // Find basket in the same turn
    var basketIdx = -1;
    for (var i = id; i >= 0; i--) {
      if (chat[i].is_user) break;
      if (chat[i].extra && chat[i].extra[BASKET_FLAG]) {
        basketIdx = i;
        break;
      }
    }
    if (basketIdx === -1) return;

    rebuildBasketDisplay(ctx, basketIdx);
    if (ctx.saveChat) ctx.saveChat();

    console.log(LOG_PREFIX + ' Basket updated after swipe #' + id);
  }

  // ============================================================
  // Helpers
  // ============================================================

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /**
   * Returns a fresh name2 (character name) by re-calling getContext().
   * ctx.name2 is a snapshot that may still be "SillyTavern System" at init time.
   */
  function getLiveName2(ctx) {
    try {
      var fresh = SillyTavern && SillyTavern.getContext ? SillyTavern.getContext() : null;
      var n2 = fresh && fresh.name2;
      if (typeof n2 === 'string' && n2.trim() && n2 !== 'SillyTavern System') return n2;
    } catch (e) { /* ignore */ }
    var fallback = ctx && typeof ctx.name2 === 'string' ? ctx.name2 : '';
    return (fallback && fallback !== 'SillyTavern System') ? fallback : '';
  }

  function isBasketInLastTurn(chat, basketIdx) {
    for (var i = basketIdx + 1; i < chat.length; i++) {
      if (chat[i] && chat[i].is_user) return false;
    }
    return true;
  }

  /**
   * Marks the basket DOM node and, when applicable, shows swipe controls on it.
   * IMPORTANT: The actual swipe target remains chat[chat.length - 1].
   */
  function updateBasketSwipeProxyUi(ctx, basketIdx) {
    var $ = window.$;
    if (!$) return;

    var chat = ctx.chat;
    if (!Array.isArray(chat) || chat.length === 0) return;

    var basketEl = $('#chat .mes[mesid="' + basketIdx + '"]');
    if (!basketEl.length) return;

    // Only one swipe proxy should be active in the DOM at a time.
    $('#chat .mes[data-tooluse-swipe-proxy="true"]').not(basketEl).removeAttr('data-tooluse-swipe-proxy');

    // Always mark the basket message in DOM
    basketEl.attr('data-tooluse-basket', 'true');

    // Only the last turn can proxy swipes (core only allows swiping the last message)
    var inLastTurn = isBasketInLastTurn(chat, basketIdx);
    var lastMsg = chat[chat.length - 1];

    var lastMsgSwipeable =
      !!lastMsg &&
      !lastMsg.is_user &&
      !(lastMsg.extra && lastMsg.extra.isSmallSys) &&
      !(lastMsg.extra && lastMsg.extra.swipeable === false);

    var shouldProxy = inLastTurn && lastMsgSwipeable;
    if (shouldProxy) {
      basketEl.attr('data-tooluse-swipe-proxy', 'true');
    } else {
      basketEl.removeAttr('data-tooluse-swipe-proxy');
      return;
    }

    // Sync counter + chevrons with the last message swipe state
    var total = (lastMsg && Array.isArray(lastMsg.swipes) && lastMsg.swipes.length) ? lastMsg.swipes.length : 1;
    var swipeId = (lastMsg && typeof lastMsg.swipe_id === 'number') ? lastMsg.swipe_id : 0;
    var current = swipeId + 1;
    var counterText = (isNaN(current) || isNaN(total)) ? '' : (current + '\u200b/\u200b' + total);

    var counterEl = basketEl.find('.swipes-counter');
    if (counterEl.length) {
      counterEl.text(counterText).prop('hidden', false);
    }

    var leftEl = basketEl.find('.swipe_left');
    if (leftEl.length) {
      leftEl.prop('hidden', total <= 1);
    }

    var rightEl = basketEl.find('.swipe_right');
    if (rightEl.length) {
      rightEl.prop('hidden', false);
    }
  }

  function installSwipeProxyHandlers(ctx) {
    var $ = window.$;
    if (!$) return;

    // Prevent duplicate handlers if init() ever runs twice.
    if (installSwipeProxyHandlers._installed) return;
    installSwipeProxyHandlers._installed = true;

    // Click proxy: basket chevrons -> swipe the last message in chat.
    //
    // ST's swipe() resolves mesId from event.currentTarget's closest .mes[mesid].
    // We find the actual last message's DOM element and trigger a native click
    // on its .swipe_right / .swipe_left button, so ST resolves everything naturally.
    //
    // Message order in a tool-call turn:
    //   [basket(assistant)] → [tool_invocation(system)] → [continuation(assistant)]
    // chat[last] = continuation — this is what should be swiped.
    //
    // If chat[last] is somehow a system message (isSmallSys), we walk backwards
    // to find the last swipeable assistant message and click its swipe button.

    function findLastSwipeTarget() {
      var chat = ctx.chat;
      if (!Array.isArray(chat) || chat.length === 0) return -1;

      // Prefer chat.length - 1 (ST requires this for isMessageSwipeable)
      var last = chat[chat.length - 1];
      if (last && !last.is_user && !last.is_system &&
          !(last.extra && last.extra.isSmallSys)) {
        return chat.length - 1;
      }

      // Fallback: can't swipe a system message at the end.
      // Log a warning — this shouldn't normally happen in a completed tool-call turn.
      console.warn(LOG_PREFIX + ' Last message is not swipeable (is_system/isSmallSys). Swipe proxy cannot work.');
      return -1;
    }

    $(document).on('click', '.mes[data-tooluse-swipe-proxy="true"] .swipe_right', function (e) {
      e && e.preventDefault && e.preventDefault();
      e && e.stopPropagation && e.stopPropagation();
      try {
        var targetIdx = findLastSwipeTarget();
        if (targetIdx < 0) return;
        var targetEl = $('#chat .mes[mesid="' + targetIdx + '"]');
        if (targetEl.length) {
          // Ensure the hidden element's swipe button is clickable
          var btn = targetEl.find('.swipe_right');
          btn.prop('hidden', false);
          btn[0] && btn[0].click();
        }
      } catch (err) {
        console.warn(LOG_PREFIX + ' Swipe proxy (right) failed', err);
      }
    });

    $(document).on('click', '.mes[data-tooluse-swipe-proxy="true"] .swipe_left', function (e) {
      e && e.preventDefault && e.preventDefault();
      e && e.stopPropagation && e.stopPropagation();
      try {
        var targetIdx = findLastSwipeTarget();
        if (targetIdx < 0) return;
        var targetEl = $('#chat .mes[mesid="' + targetIdx + '"]');
        if (targetEl.length) {
          var btn = targetEl.find('.swipe_left');
          btn.prop('hidden', false);
          btn[0] && btn[0].click();
        }
      } catch (err) {
        console.warn(LOG_PREFIX + ' Swipe proxy (left) failed', err);
      }
    });
  }

  // ============================================================
  // Bootstrap
  // ============================================================

  function init() {
    var ctx = SillyTavern && SillyTavern.getContext ? SillyTavern.getContext() : null;
    if (!ctx) {
      console.warn(LOG_PREFIX + ' SillyTavern context not available.');
      return;
    }

    var eventSource = ctx.eventSource;
    var event_types = ctx.event_types;

    // 1. Strip suffix prompts
    eventSource.on(event_types.CHAT_COMPLETION_PROMPT_READY, function (eventData) {
      if (eventData.dryRun) return;
      cleanupToolCallContinuation(eventData.chat);
    });

    // 2. Basket: handle tool invocation
    eventSource.on(event_types.TOOL_CALLS_RENDERED, function () {
      onToolCallsRendered(ctx);
    });

    // 3. Basket: handle continuation
    eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, function (messageId) {
      onCharacterMessageRendered(ctx, messageId);
    });

    // 3.5 Basket: refresh after swipe (proxy or normal)
    eventSource.on(event_types.MESSAGE_SWIPED, function (messageId) {
      onMessageSwiped(ctx, messageId);
    });

    // 4. Rebuild all baskets on chat restore (hide continuations, refresh display)
    eventSource.on(event_types.CHAT_CHANGED, function () {
      var chat = ctx.chat;
      if (!Array.isArray(chat) || chat.length === 0) return;

      for (var i = 0; i < chat.length; i++) {
        if (chat[i].extra && chat[i].extra[BASKET_FLAG]) {
          rebuildBasketDisplay(ctx, i);
        }
      }
      console.log(LOG_PREFIX + ' Rebuilt all baskets after chat restore.');
    });

    // 5. Rebuild basket after message edit (ST renders mes, not display_text)
    eventSource.on(event_types.MESSAGE_UPDATED, function (messageId) {
      var chat = ctx.chat;
      if (!Array.isArray(chat) || messageId < 0 || messageId >= chat.length) return;

      var msg = chat[messageId];

      // If the edited message IS a basket, rebuild it
      if (msg.extra && msg.extra[BASKET_FLAG]) {
        rebuildBasketDisplay(ctx, messageId);
        if (ctx.saveChat) ctx.saveChat();
        console.log(LOG_PREFIX + ' Rebuilt basket #' + messageId + ' after edit.');
        return;
      }

      // If the edited message is inside a basket's turn, find and rebuild the basket
      for (var i = messageId - 1; i >= 0; i--) {
        if (chat[i].is_user) break;
        if (chat[i].extra && chat[i].extra[BASKET_FLAG]) {
          rebuildBasketDisplay(ctx, i);
          if (ctx.saveChat) ctx.saveChat();
          console.log(LOG_PREFIX + ' Rebuilt basket #' + i + ' after editing msg #' + messageId);
          return;
        }
      }
    });

    // 6. Swipe proxy: make basket swipes clickable
    installSwipeProxyHandlers(ctx);

    console.log(LOG_PREFIX + ' Initialized: suffix cleanup + basket model (display_text).');
  }

  var ctx = SillyTavern && SillyTavern.getContext ? SillyTavern.getContext() : null;
  if (ctx) {
    var initialized = false;
    var tryInit = function () {
      if (initialized) return;
      initialized = true;
      init();
    };
    ctx.eventSource.on(ctx.event_types.APP_READY, tryInit);
    tryInit();
  }
})();
