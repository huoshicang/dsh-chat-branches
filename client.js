(function () {
  'use strict'

var STORAGE_KEY = 'dsh-chat-branches:v3'
  var LEGACY_KEY = 'dsh-chat-branches:v2'
  var REVISION_COMMAND = '/chat-branches-rewrite '
  var pendingMutations = Object.create(null)
  var observedMaxTurns = Object.create(null)
  var visibilityRefresher = null

  function emptyRegistry() {
    return { version: 3, hiddenHistory: {}, sessions: {} }
  }

  function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
  }

  function isTurn(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0
  }

  function cloneSessionState(state) {
    return Object.assign({}, state, { revisions: Object.assign({}, state.revisions), groups: Object.assign({}, state.groups) })
  }

  function normalizeSession(value) {
    if (!isRecord(value) || !isRecord(value.revisions)) return null
    var keys = Object.keys(value.revisions)
    var revisions = {}
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i]
      var source = value.revisions[key]
      if (!isRecord(source) || source.id !== key || typeof source.id !== 'string') return null
      if (source.parentId !== null && (typeof source.parentId !== 'string' || source.parentId.length === 0)) return null
      if (!isTurn(source.rawStartTurn)) return null
      if (source.rawEndTurn !== null && (!isTurn(source.rawEndTurn) || source.rawEndTurn < source.rawStartTurn)) return null
      if (source.replacedTurn !== null && !isTurn(source.replacedTurn)) return null
      revisions[key] = {
        id: key,
        parentId: source.parentId,
        createdAt: typeof source.createdAt === 'number' && isFinite(source.createdAt) ? source.createdAt : 0,
        replacedTurn: source.replacedTurn === null ? null : source.replacedTurn,
        rawStartTurn: source.rawStartTurn,
        rawEndTurn: source.rawEndTurn === null ? null : source.rawEndTurn,
      }
    }

    var rootId = null
    Object.keys(revisions).forEach(function (id) { if (revisions[id].parentId === null && rootId === null) rootId = id })
    if (rootId === null) return null
    var connected = {}
    connected[rootId] = revisions[rootId]
    var grew = true
    while (grew) {
      grew = false
      Object.keys(revisions).forEach(function (id) {
        if (connected[id] !== undefined) return
        var parentId = revisions[id].parentId
        if (typeof parentId === 'string' && connected[parentId] !== undefined) {
          connected[id] = revisions[id]
          grew = true
        }
      })
    }
    var ids = Object.keys(connected)
    if (ids.length === 0) return null

    var depth = {}
    function depthOf(id) {
      if (depth[id] !== undefined) return depth[id]
      var parentId = connected[id].parentId
      depth[id] = parentId === null || connected[parentId] === undefined ? 0 : depthOf(parentId) + 1
      return depth[id]
    }
    ids.forEach(depthOf)
    var deepest = rootId
    ids.forEach(function (id) { if (depthOf(id) > depthOf(deepest)) deepest = id })

    var groups = {}
    if (isRecord(value.groups)) {
      Object.keys(value.groups).forEach(function (key) {
        if (!/^[1-9][0-9]*$/.test(key)) return
        var group = value.groups[key]
        if (!isRecord(group) || !Array.isArray(group.members)) return
        var members = []
        group.members.forEach(function (id) {
          if (typeof id === 'string' && connected[id] !== undefined && members.indexOf(id) < 0) members.push(id)
        })
        if (members.length < 2) return
        groups[key] = { ordinal: Number(key), members: members }
      })
    }

    return {
      activeId: connected[value.activeId] !== undefined ? value.activeId : rootId,
      liveId: connected[value.liveId] !== undefined ? value.liveId : deepest,
      revisions: connected,
      groups: groups,
    }
  }

  function normalizeRegistry(value) {
    var result = emptyRegistry()
    if (!isRecord(value) || value.version !== 3) return result
    if (isRecord(value.hiddenHistory)) {
      Object.keys(value.hiddenHistory).forEach(function (sessionId) {
        if (sessionId.length > 0 && value.hiddenHistory[sessionId] === true) result.hiddenHistory[sessionId] = true
      })
    }
    if (isRecord(value.sessions)) {
      Object.keys(value.sessions).forEach(function (sessionId) {
        if (sessionId.length === 0) return
        var state = normalizeSession(value.sessions[sessionId])
        if (state !== null) result.sessions[sessionId] = state
      })
    }
    return result
  }

  function readRegistry() {
    var result = emptyRegistry()
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY)
      if (raw !== null) result = normalizeRegistry(JSON.parse(raw))
      if (Object.keys(result.hiddenHistory).length === 0) {
        var legacyRaw = window.localStorage.getItem(LEGACY_KEY)
        if (legacyRaw !== null) {
          var legacy = JSON.parse(legacyRaw)
          if (isRecord(legacy)) {
            if (isRecord(legacy.hiddenHistory)) {
              Object.keys(legacy.hiddenHistory).forEach(function (sessionId) {
                if (legacy.hiddenHistory[sessionId] === true) result.hiddenHistory[sessionId] = true
              })
            } else if (isRecord(legacy.groups)) {
              Object.keys(legacy.groups).forEach(function (key) {
                var group = legacy.groups[key]
                if (isRecord(group) && Array.isArray(group.members)) group.members.forEach(function (sessionId) {
                  if (typeof sessionId === 'string') result.hiddenHistory[sessionId] = true
                })
              })
            }
          }
        }
      }
    } catch (error) {}
    return result
  }

  var registry = readRegistry()
  var registryListeners = new Set()

  function getRegistry() {
    return registry
  }

  function subscribeRegistry(listener) {
    registryListeners.add(listener)
    return function () { registryListeners.delete(listener) }
  }

  function publishRegistry(next) {
    registry = next
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch (error) {}
    registryListeners.forEach(function (listener) { listener() })
    if (visibilityRefresher !== null) {
      try { visibilityRefresher() } catch (error) {}
    }
  }

  function refreshRegistry() {
    try {
      var next = readRegistry()
      var changed = JSON.stringify(registry) !== JSON.stringify(next)
      registry = next
      if (changed) registryListeners.forEach(function (listener) { listener() })
      if (visibilityRefresher !== null) visibilityRefresher()
    } catch (error) {}
  }

  function pruneRegistry(current, liveSessionIds) {
    var next = emptyRegistry()
    Object.keys(current.hiddenHistory || {}).forEach(function (sessionId) {
      if (current.hiddenHistory[sessionId] === true && liveSessionIds.has(sessionId)) next.hiddenHistory[sessionId] = true
    })
    Object.keys(current.sessions || {}).forEach(function (sessionId) {
      if (liveSessionIds.has(sessionId) && current.sessions[sessionId] !== undefined) next.sessions[sessionId] = current.sessions[sessionId]
    })
    return JSON.stringify(next) === JSON.stringify(current) ? current : next
  }

  function stateFor(current, sessionId) {
    return current && current.sessions && current.sessions[sessionId] ? current.sessions[sessionId] : null
  }

  function chainOf(state, revisionId) {
    var chain = []
    var seen = new Set()
    var id = revisionId
    while (typeof id === 'string' && !seen.has(id)) {
      var revision = state && state.revisions ? state.revisions[id] : undefined
      if (!revision) break
      seen.add(id)
      chain.push(revision)
      id = revision.parentId
    }
    return chain.reverse()
  }

  function visibleIntervals(state) {
    if (state === null) return null
    var chain = chainOf(state, state.activeId)
    var intervals = []
    for (var i = 0; i < chain.length; i++) {
      var revision = chain[i]
      var next = chain[i + 1]
      var start = i === 0 && revision.parentId === null ? 0 : revision.rawStartTurn
      var end = next ? next.replacedTurn - 1 : revision.rawEndTurn
      if (typeof end === 'number' && end >= start) intervals.push([start, end])
    }
    return intervals
  }

  function isTurnVisible(state, turn) {
    var intervals = visibleIntervals(state)
    if (intervals === null) return true
    for (var i = 0; i < intervals.length; i++) {
      if (turn >= intervals[i][0] && turn <= intervals[i][1]) return true
    }
    return false
  }

  function highestRawTurn(chat) {
    if (!chat) return 0
    var max = 0
    var timeline = chat.timeline
    if (timeline && Array.isArray(timeline.turnOrder)) {
      for (var i = 0; i < timeline.turnOrder.length; i++) {
        var ordered = timeline.turnOrder[i]
        if (typeof ordered === 'number' && ordered > max) max = ordered
      }
    }
    try {
      if (chat.nodes && typeof chat.nodes.values === 'function') {
        var values = Array.from(chat.nodes.values())
        for (var j = 0; j < values.length; j++) {
          var node = values[j]
          if (!node) continue
          var locationTurn = node.location && node.location.turn && node.location.turn.turn
          if (typeof locationTurn === 'number' && locationTurn > max) max = locationTurn
          var dataTurn = node.data && node.data.turn
          if (typeof dataTurn === 'number' && dataTurn > max) max = dataTurn
          if (dataTurn && typeof dataTurn === 'object' && typeof dataTurn.turn === 'number' && dataTurn.turn > max) max = dataTurn.turn
        }
      }
    } catch (error) {}
    return max
  }

  function syncSessionTracker(sessionId, chat) {
    var max = highestRawTurn(chat)
    if (max > 0) observedMaxTurns[sessionId] = Math.max(observedMaxTurns[sessionId] || 0, max)
    if (pendingMutations[sessionId]) return
    var state = stateFor(registry, sessionId)
    var next = null
    if (state === null) {
      if (max <= 0) return
      next = Object.assign({}, registry, {
        sessions: Object.assign({}, registry.sessions, {
          [sessionId]: {
            activeId: 'root',
            liveId: 'root',
            revisions: { root: { id: 'root', parentId: null, createdAt: 0, replacedTurn: null, rawStartTurn: 0, rawEndTurn: max } },
            groups: {},
          },
        }),
      })
    } else {
      var live = state.revisions[state.liveId]
      if (!live) return
      var end = live.rawEndTurn === null ? -1 : live.rawEndTurn
      if (max > end) {
        var updated = cloneSessionState(state)
        updated.revisions[live.id] = Object.assign({}, live, { rawEndTurn: max })
        if (state.activeId !== state.liveId) updated.activeId = state.liveId
        next = Object.assign({}, registry, { sessions: Object.assign({}, registry.sessions, { [sessionId]: updated }) })
      }
    }
    if (next !== null) publishRegistry(next)
  }

  function setActiveRevision(sessionId, revisionId) {
    var state = stateFor(registry, sessionId)
    if (state === null || state.revisions[revisionId] === undefined || state.activeId === revisionId) return
    var nextState = cloneSessionState(state)
    nextState.activeId = revisionId
    publishRegistry(Object.assign({}, registry, { sessions: Object.assign({}, registry.sessions, { [sessionId]: nextState }) }))
  }

  function newRevisionId() {
    return 'r' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9)
  }

  function recordRevision(input) {
    var current = registry
    var state = stateFor(current, input.sessionId)
    if (state === null) {
      state = {
        activeId: 'root',
        liveId: 'root',
        revisions: { root: { id: 'root', parentId: null, createdAt: 0, replacedTurn: null, rawStartTurn: 0, rawEndTurn: input.maxBeforeTurn } },
        groups: {},
      }
    }
    var parent = state.revisions[state.liveId]
    if (!parent) throw new Error('Could not find the current conversation position.')
    var nextState = cloneSessionState(state)
    var parentEnd = Math.max(input.maxBeforeTurn, parent.rawEndTurn === null ? input.maxBeforeTurn : parent.rawEndTurn)
    nextState.revisions[parent.id] = Object.assign({}, parent, { rawEndTurn: parentEnd })
    var child = {
      id: newRevisionId(),
      parentId: parent.id,
      createdAt: Date.now(),
      replacedTurn: input.turnNo,
      rawStartTurn: input.maxBeforeTurn + 1,
      rawEndTurn: input.maxBeforeTurn + 1,
    }
    nextState.revisions[child.id] = child
    var key = String(input.ordinal)
    var previousGroup = nextState.groups[key]
    var members = previousGroup && Array.isArray(previousGroup.members) ? previousGroup.members.slice() : [parent.id]
    if (members.indexOf(parent.id) < 0) members.unshift(parent.id)
    members.push(child.id)
    nextState.groups[key] = { ordinal: input.ordinal, members: members }
    nextState.activeId = child.id
    nextState.liveId = child.id
    observedMaxTurns[input.sessionId] = Math.max(observedMaxTurns[input.sessionId] || 0, input.maxBeforeTurn)
    publishRegistry(Object.assign({}, current, { sessions: Object.assign({}, current.sessions, { [input.sessionId]: nextState }) }))
  }

  function messageText(error) {
    if (error && typeof error.message === 'string' && error.message) return error.message
    return String(error)
  }

  window.__ModuleLoader__.load({
    id: 'dsh-chat-branches',
    factory: function (require) {
      var React = require('react')
      var h = React.createElement
      var Fragment = React.Fragment
      var NS = 'dshChatBranches'

      var zh = {
        editLabel: '编辑这条消息',
        retryLabel: '重试这次回答',
        previousAnswer: '上一个回答',
        nextAnswer: '下一个回答',
        answersLabel: '切换回答',
        answerPosition: '第 {index} / {total} 个回答',
        dialogTitle: '编辑已发送的消息',
        dialogHint: '发送后会按新内容重新生成这个回答，可在同一处切换新旧回答。',
        editedLabel: '编辑后的消息',
        send: '发送',
        sending: '正在发送…',
        cancel: '取消',
        close: '关闭',
        emptyError: '消息不能为空。',
        unchangedError: '请先修改消息内容。',
        attachmentsHint: '这条消息包含图片或文件，暂时不能编辑或重试。',
        ambiguousHint: '这一轮包含多条用户消息，暂时无法确定要重试哪一条。',
        busyHint: '请等待当前回答结束后再操作。',
        earlierAnswerHint: '当前正在查看较早的回答。切回最新回答后，才能继续编辑或重试。',
        accessHint: '当前会话没有编辑或重试权限。',
        unavailableHint: '这条消息暂时无法重新生成回答。',
        boundaryUnavailable: '找不到可重新生成的位置，可能部分历史尚未加载。',
        failed: '操作失败：{message}',
      }

      var en = {
        editLabel: 'Edit this message',
        retryLabel: 'Retry this answer',
        previousAnswer: 'Previous answer',
        nextAnswer: 'Next answer',
        answersLabel: 'Switch answers',
        answerPosition: 'Answer {index} of {total}',
        dialogTitle: 'Edit sent message',
        dialogHint: 'Sending generates a fresh answer to your edited message. You can switch between the old and new answers here.',
        editedLabel: 'Edited message',
        send: 'Send',
        sending: 'Sending…',
        cancel: 'Cancel',
        close: 'Close',
        emptyError: 'The message cannot be empty.',
        unchangedError: 'Change the message before sending.',
        attachmentsHint: 'Messages containing images or files cannot be edited or retried yet.',
        ambiguousHint: 'This turn contains more than one user message, so the message to retry is unclear.',
        busyHint: 'Wait for the current answer to finish first.',
        earlierAnswerHint: 'You are viewing an earlier answer. Switch back to the latest answer to edit or retry again.',
        accessHint: 'This session does not allow editing or retrying.',
        unavailableHint: 'This message cannot be regenerated right now.',
        boundaryUnavailable: 'Could not find a safe point to regenerate this answer. Some earlier history may not be loaded yet.',
        failed: 'Action failed: {message}',
      }

      function makeT(t) {
        if (typeof t === 'function') return t
        return function (key, args) {
          var value = zh[key] || key
          if (args) {
            value = value.replace(/\{(\w+)\}/g, function (match, name) {
              return Object.prototype.hasOwnProperty.call(args, name) ? String(args[name]) : match
            })
          }
          return value
        }
      }

      var CSS = [
        '.dsh-chat-branches-actions { display: inline-flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 2px 4px; min-height: 28px; max-width: min(100%, 36rem); }',
        '.dsh-chat-branches-tail { align-self: flex-end; justify-content: flex-end; margin-top: 4px; }',
        '.dsh-chat-branches-action { display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; width: 28px; height: 28px; padding: 6px; border: 0; border-radius: 7px; background: transparent; color: var(--dsw-alias-label-tertiary, #999); font: inherit; line-height: 0; cursor: pointer; transition: background-color 120ms ease, color 120ms ease; }',
        '.dsh-chat-branches-action:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,.08)); color: var(--dsw-alias-label-secondary, #c9c9c9); }',
        '.dsh-chat-branches-action:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, #6b9eff); outline-offset: 1px; }',
        '.dsh-chat-branches-action[aria-disabled="true"] { opacity: .38; cursor: not-allowed; }',
        '.dsh-chat-branches-action[aria-disabled="true"]:hover { background: transparent; color: var(--dsw-alias-label-tertiary, #999); }',
        '.dsh-chat-branches-pager { display: inline-flex; align-items: center; height: 28px; color: var(--dsw-alias-label-secondary, #bdbdbd); font-size: 12px; line-height: 18px; font-variant-numeric: tabular-nums; white-space: nowrap; user-select: none; }',
        '.dsh-chat-branches-page { width: 24px; height: 28px; padding: 4px; }',
        '.dsh-chat-branches-count { padding: 0 4px; min-width: 32px; text-align: center; }',
        '.dsh-chat-branches-inline-error { flex: 1 1 100%; max-width: 100%; color: var(--dsw-alias-state-error-primary, #ff6b6b); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; text-align: right; }',
        '.dsh-chat-branches-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }',
        '.dsh-chat-branches-dialog { box-sizing: border-box; width: min(35rem, calc(100vw - 2rem)); max-height: calc(100dvh - 2rem); margin: auto; padding: 0; overflow: hidden; border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,.16)); border-radius: var(--dsw-radius-lg, 16px); background: var(--dsw-alias-bg-layer-1, #20242c); color: var(--dsw-alias-label-primary, #f2f2f2); box-shadow: var(--dsw-elevation-prominent, 0 16px 48px rgba(0,0,0,.42)); }',
        '.dsh-chat-branches-dialog::backdrop { background: rgba(0,0,0,.55); }',
        '.dsh-chat-branches-form { display: flex; flex-direction: column; gap: 10px; padding: 20px; overflow-y: auto; max-height: calc(100dvh - 2rem); box-sizing: border-box; }',
        '.dsh-chat-branches-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }',
        '.dsh-chat-branches-title { margin: 0; font-size: 16px; line-height: 24px; font-weight: 600; }',
        '.dsh-chat-branches-close { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 5px; border: 0; border-radius: 7px; background: transparent; color: var(--dsw-alias-label-tertiary, #999); cursor: pointer; }',
        '.dsh-chat-branches-close:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,.08)); color: var(--dsw-alias-label-primary, #eee); }',
        '.dsh-chat-branches-close:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, #6b9eff); }',
        '.dsh-chat-branches-hint { margin: 0 0 4px; color: var(--dsw-alias-label-secondary, #b9b9b9); font-size: 12px; line-height: 19px; }',
        '.dsh-chat-branches-label { color: var(--dsw-alias-label-secondary, #b9b9b9); font-size: 12px; line-height: 18px; }',
        '.dsh-chat-branches-textarea { box-sizing: border-box; width: 100%; min-height: 9rem; max-height: 40vh; resize: vertical; padding: 11px 12px; border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,.18)); border-radius: 10px; outline: none; background: var(--dsw-alias-bg-base, #171a20); color: var(--dsw-alias-label-primary, #f2f2f2); font: inherit; font-size: 14px; line-height: 1.6; }',
        '.dsh-chat-branches-textarea:focus { border-color: var(--dsw-focus-ring-color, #6b9eff); box-shadow: 0 0 0 1px var(--dsw-focus-ring-color, #6b9eff); }',
        '.dsh-chat-branches-textarea[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary, #ff6b6b); }',
        '.dsh-chat-branches-error { color: var(--dsw-alias-state-error-primary, #ff6b6b); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }',
        '.dsh-chat-branches-buttons { display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin-top: 6px; }',
        '.dsh-chat-branches-btn { height: 34px; padding: 0 14px; border: 1px solid transparent; border-radius: 9px; font: inherit; font-size: 13px; line-height: 20px; cursor: pointer; }',
        '.dsh-chat-branches-btn:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, #6b9eff); outline-offset: 1px; }',
        '.dsh-chat-branches-btn[disabled] { opacity: .45; cursor: not-allowed; }',
        '.dsh-chat-branches-btn-secondary { border-color: var(--dsw-alias-border-l2, rgba(255,255,255,.18)); background: transparent; color: var(--dsw-alias-label-primary, #eee); }',
        '.dsh-chat-branches-btn-secondary:hover:not([disabled]) { background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,.08)); }',
        '.dsh-chat-branches-btn-primary { background: var(--dsw-alias-button-primary-fill, #2f66e0); color: var(--dsw-alias-label-primary-foreground, #fff); font-weight: 500; }',
        '.dsh-chat-branches-btn-primary:hover:not([disabled]) { background: var(--dsw-alias-button-primary-hover, #2052c4); }',
        '.dsh-chat-branches-inherited-history { display: flex; align-items: center; gap: 12px; padding: 2px 0 20px; -webkit-user-select: none; user-select: none; }',
        '.dsh-chat-branches-inherited-history-line { flex: 1 1 0; min-width: 16px; border-top: 0.5px solid var(--dsw-alias-border-l2); }',
        '.dsh-chat-branches-inherited-history-caption { flex: 0 1 auto; display: flex; align-items: center; gap: 6px; min-width: 0; color: var(--dsw-alias-label-tertiary); }',
        '.dsh-chat-branches-inherited-history-icon { flex: none; width: calc(14px + var(--dsh-content-font-delta, 0px)); height: calc(14px + var(--dsh-content-font-delta, 0px)); }',
        '.dsh-chat-branches-inherited-history-label { flex: 0 1 auto; min-width: 0; overflow: hidden; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(24px + var(--dsh-content-font-delta, 0px)); text-overflow: ellipsis; white-space: nowrap; }',
        '@media (max-width: 520px) { .dsh-chat-branches-form { padding: 16px; } }',
        '@media (prefers-reduced-motion: reduce) { .dsh-chat-branches-action { transition: none; } }',
      ].join('\n')

      function BranchIcon() {
        return h('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1, strokeLinecap: 'round', strokeLinejoin: 'round', className: 'dsh-chat-branches-inherited-history-icon', 'aria-hidden': true, focusable: false },
          h('path', { d: 'M1.015 8H5.696c.723 0 1.084 0 1.425-.08a2.7 2.7 0 0 0 .857-.35c.3-.18.558-.433 1.075-.939l2.275-2.225' }),
          h('path', { d: 'M1.012 8h4.684c.723 0 1.084 0 1.425.08a2.7 2.7 0 0 1 .857.35c.3.18.558.433 1.075.939l2.275 2.225' }),
          h('circle', { cx: 12.4502, cy: 3.3079, r: 1.56962 }),
          h('circle', { cx: 12.4502, cy: 12.6921, r: 1.56962 }))
      }

      function Icon(name) {
        var paths = {
          edit: ['M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z', 'M15 5l4 4'],
          retry: ['M20 11a8 8 0 1 0-2.3 5.7', 'M20 4v7h-7'],
          previous: ['M15 18l-6-6 6-6'],
          next: ['M9 18l6-6-6-6'],
          close: ['M18 6L6 18', 'M6 6l12 12'],
        }
        return h('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false },
          paths[name].map(function (d) { return h('path', { key: d, d: d }) }))
      }

      function humanUserNodes(chat) {
        if (!chat || !chat.nodes || typeof chat.nodes.values !== 'function') return []
        var seen = new Set()
        return Array.from(chat.nodes.values()).filter(function (node) {
          var data = node && node.data
          var isHuman = node && node.kind === 'user' && data && typeof data.messageId === 'string' && typeof data.seq === 'number'
            && data.source && typeof data.source === 'object' && data.source.kind === 'user'
          if (!isHuman || seen.has(data.messageId)) return false
          seen.add(data.messageId)
          return true
        }).sort(function (a, b) { return a.data.seq - b.data.seq })
      }

      function userTurnNumber(node) {
        var location = node && node.location
        if (location && (location.kind === 'turn' || location.kind === 'step') && location.turn) return location.turn.turn
        return undefined
      }

      function textOfContent(content) {
        if (!Array.isArray(content)) return { text: '', hasNonText: true }
        var pieces = []
        var hasNonText = false
        content.forEach(function (block) {
          if (block && block.type === 'text' && typeof block.text === 'string') pieces.push(block.text)
          else hasNonText = true
        })
        return { text: pieces.join(''), hasNonText: hasNonText }
      }

      function describeHuman(node) {
        var content = textOfContent(node.data.content)
        return {
          node: node,
          messageId: node.data.messageId,
          text: content.text,
          hasNonText: content.hasNonText,
          turnNo: userTurnNumber(node),
        }
      }

      function findHumanForTurn(chat, turnNo) {
        var humans = humanUserNodes(chat)
        var matched = []
        for (var i = 0; i < humans.length; i++) {
          if (userTurnNumber(humans[i]) === turnNo) matched.push(i)
        }
        if (matched.length === 0) return null
        var info = describeHuman(humans[matched[0]])
        if (matched.length > 1) info.ambiguous = true
        return info
      }

      function localizedError(t, error) {
        if (error && typeof error.userKey === 'string') return t(error.userKey)
        return t('failed', { message: messageText(error) })
      }

      return {
        inject: ['slots', 'sessions', 'locale', 'remote', 'remote:commands'],
        apply: function (ctx) {
          var sessions = ctx.get('sessions')
          var dynamicStyle = null
          var scopeCounter = 0

          ctx.effect(function () { return ctx.locale.register(NS, { zh: zh, en: en }) })

          function refreshVisibilityRules() {
            if (dynamicStyle === null) return
            var roots = document.querySelectorAll('[data-dsh-cb-scope][data-dsh-cb-session]')
            var parts = []
            var seen = new Set()
            for (var i = 0; i < roots.length; i++) {
              var root = roots[i]
              var token = root.getAttribute('data-dsh-cb-scope')
              var sessionId = root.getAttribute('data-dsh-cb-session')
              if (!token || !sessionId || seen.has(token)) continue
              seen.add(token)
              var state = stateFor(registry, sessionId)
              if (state === null) continue
              var max = observedMaxTurns[sessionId] || 0
              Object.keys(state.revisions).forEach(function (id) {
                var end = state.revisions[id].rawEndTurn
                if (typeof end === 'number' && end > max) max = end
              })
              for (var turn = 1; turn <= max; turn++) {
                if (isTurnVisible(state, turn)) continue
                parts.push('[data-dsh-cb-scope="' + token + '"] [data-chat-turn="' + turn + '"] { display: none !important; }')
              }
            }
            dynamicStyle.textContent = parts.join('\n')
          }

          ctx.effect(function () {
            var style = document.createElement('style')
            style.setAttribute('data-dsh-chat-branches', 'style')
            style.textContent = CSS
            document.head.appendChild(style)
            var rules = document.createElement('style')
            rules.setAttribute('data-dsh-chat-branches', 'visibility')
            document.head.appendChild(rules)
            dynamicStyle = rules
            visibilityRefresher = refreshVisibilityRules
            refreshVisibilityRules()
            return function () {
              style.remove()
              rules.remove()
              dynamicStyle = null
              visibilityRefresher = null
            }
          })

          ctx.effect(function () {
            var onStorage = function (event) {
              if (event.key === STORAGE_KEY || event.key === LEGACY_KEY) refreshRegistry()
            }
            window.addEventListener('storage', onStorage)
            return function () { window.removeEventListener('storage', onStorage) }
          })

          ctx.effect(function () {
            var syncMembership = function () {
              var catalog = sessions.list.getSnapshot()
              if (!catalog || catalog.phase !== 'ready' || !Array.isArray(catalog.ids)) return
              var liveIds = new Set(catalog.ids)
              var next = pruneRegistry(registry, liveIds)
              Object.keys(observedMaxTurns).forEach(function (sessionId) {
                if (!liveIds.has(sessionId)) delete observedMaxTurns[sessionId]
              })
              if (next !== registry) publishRegistry(next)
            }
            syncMembership()
            return sessions.list.subscribe(syncMembership)
          })

          function useRegistry() {
            return React.useSyncExternalStore(subscribeRegistry, getRegistry, getRegistry)
          }

          function useVisibilityAnchor(sessionId, chat) {
            var anchorRef = React.useRef(null)
            React.useEffect(function () {
              var anchor = anchorRef.current
              var root = anchor && anchor.closest ? anchor.closest('[data-chat-flow]') : null
              if (root) {
                if (!root.getAttribute('data-dsh-cb-scope')) {
                  scopeCounter += 1
                  root.setAttribute('data-dsh-cb-scope', 's' + String(scopeCounter))
                }
                root.setAttribute('data-dsh-cb-session', sessionId)
              }
              syncSessionTracker(sessionId, chat)
              refreshVisibilityRules()
            })
            return anchorRef
          }

          function visibleHumanNodes(chat, sessionId, current) {
            var state = stateFor(current, sessionId)
            if (state === null) return humanUserNodes(chat)
            return humanUserNodes(chat).filter(function (node) {
              var turnNo = userTurnNumber(node)
              return typeof turnNo === 'number' && isTurnVisible(state, turnNo)
            })
          }

          function ordinalOfHuman(humans, messageId, turnNo) {
            for (var i = 0; i < humans.length; i++) {
              var node = humans[i]
              if (messageId !== undefined && node.data.messageId === messageId) return i + 1
              if (messageId === undefined && userTurnNumber(node) === turnNo) return i + 1
            }
            return -1
          }

          function activeMemberIndex(state, members) {
            if (state === null) return -1
            var chain = chainOf(state, state.activeId)
            var activeIds = new Set(chain.map(function (revision) { return revision.id }))
            for (var i = members.length - 1; i >= 0; i--) {
              if (activeIds.has(members[i])) return i
            }
            return -1
          }

          function InheritedHistoryNodeView(props) {
            var registry = useRegistry()
            var origin = props.useSessions(function (state) { return state.byId[props.sessionId]?.origin })
            if (origin === 'rewind' || registry.hiddenHistory[props.sessionId] === true) return null
            var label = props.t('message.inheritedHistory')
            return h('div', { className: 'dsh-chat-branches-inherited-history', role: 'separator', 'aria-label': label },
              h('span', { className: 'dsh-chat-branches-inherited-history-line', 'aria-hidden': true }),
              h('span', { className: 'dsh-chat-branches-inherited-history-caption', 'aria-hidden': true },
                BranchIcon(),
                h('span', { className: 'dsh-chat-branches-inherited-history-label' }, label)),
              h('span', { className: 'dsh-chat-branches-inherited-history-line', 'aria-hidden': true }))
          }

          async function rewriteInPlace(input) {
            var sessionId = input.sessionId
            pendingMutations[sessionId] = true
            try {
              var payload = JSON.stringify({ text: input.text, seq: input.seq })
              var result = await ctx.remote.commands.execute(sessionId, REVISION_COMMAND + payload, [])
              if (!result || result.ok !== true) {
                var reason = result && result.error && result.error.message ? result.error.message : 'The conversation did not accept this change.'
                throw new Error(reason)
              }
              var executed = result.value
              if (!executed || !executed.result) throw new Error('The conversation did not accept this change.')
              if (executed.result.kind === 'error') throw new Error(executed.result.text || 'The conversation did not accept this change.')
              recordRevision({
                sessionId: sessionId,
                ordinal: input.ordinal,
                turnNo: input.turnNo,
                maxBeforeTurn: input.maxBeforeTurn,
              })
            } finally {
              delete pendingMutations[sessionId]
              refreshVisibilityRules()
            }
          }

          function UserEditActions(props) {
            var t = makeT(props.t)
            var chat = props.useChat(function (snapshot) { return snapshot })
            var registry = useRegistry()
            var running = props.useSession(function (s) { return s.running || s.pendingSubmissions.length > 0 })
            var ready = props.useSession(function (s) { return s.openState === 'open' })
            var promptAllowed = props.useAccess('session/prompt')
            var scopeRef = useVisibilityAnchor(props.sessionId, chat)
            var state = React.useState(false)
            var open = state[0]
            var setOpen = state[1]
            var draftState = React.useState('')
            var draft = draftState[0]
            var setDraft = draftState[1]
            var busyState = React.useState(false)
            var busy = busyState[0]
            var setBusy = busyState[1]
            var errorState = React.useState('')
            var error = errorState[0]
            var setError = errorState[1]
            var dialogRef = React.useRef(null)
            var triggerRef = React.useRef(null)
            var textareaRef = React.useRef(null)
            var titleId = React.useId()
            var errorId = React.useId()
            var textareaId = React.useId()
            var editHintId = React.useId()

            var humans = visibleHumanNodes(chat, props.sessionId, registry)
            var info = React.useMemo(function () {
              for (var i = 0; i < humans.length; i++) {
                if (humans[i].data.messageId === props.messageId) return describeHuman(humans[i])
              }
              return null
            }, [chat, props.messageId, registry])
            var ordinal = info === null ? -1 : ordinalOfHuman(humans, props.messageId)
            var current = stateFor(registry, props.sessionId)
            var historical = current !== null && current.activeId !== current.liveId

            React.useEffect(function () {
              if (!open) return
              var dialog = dialogRef.current
              if (dialog && !dialog.open && typeof dialog.showModal === 'function') {
                try { dialog.showModal() } catch (error) {}
              }
              if (textareaRef.current) textareaRef.current.focus()
              return function () {
                if (dialog && dialog.open) {
                  try { dialog.close() } catch (error) {}
                }
              }
            }, [open])

            if (info === null) return null

            var unsupported = info.hasNonText || info.turnNo === undefined || info.text.trim() === ''
            var blocked = busy || !ready || running || promptAllowed === false || unsupported || historical
            var reason = unsupported ? t('attachmentsHint') : !ready ? t('unavailableHint') : promptAllowed === false ? t('accessHint') : (running || busy) ? t('busyHint') : historical ? t('earlierAnswerHint') : t('editLabel')

            function openDialog() {
              if (blocked) return
              setDraft(info.text)
              setError('')
              setOpen(true)
            }

            function closeDialog() {
              if (busy) return
              var dialog = dialogRef.current
              if (dialog && dialog.open) {
                try { dialog.close() } catch (error) {}
              }
              setOpen(false)
              setError('')
              if (triggerRef.current) {
                try { triggerRef.current.focus() } catch (error) {}
              }
            }

            async function submit(event) {
              event.preventDefault()
              if (blocked) return
              if (draft.trim() === '') { setError(t('emptyError')); return }
              if (draft === info.text) { setError(t('unchangedError')); return }
              setBusy(true)
              setError('')
              try {
                await rewriteInPlace({
                  sessionId: props.sessionId,
                  turnNo: info.turnNo,
                  ordinal: ordinal,
                  seq: info.node.data.seq,
                  text: draft,
                  maxBeforeTurn: highestRawTurn(chat),
                })
                setBusy(false)
                setOpen(false)
              } catch (failure) {
                setBusy(false)
                setError(localizedError(t, failure))
              }
            }

            return h(Fragment, null,
              h('button', {
                type: 'button',
                ref: triggerRef,
                className: 'dsh-chat-branches-action',
                'aria-label': t('editLabel'),
                title: reason,
                'aria-disabled': blocked ? 'true' : undefined,
                'aria-describedby': blocked ? editHintId : undefined,
                onClick: openDialog,
              }, Icon('edit')),
              blocked ? h('span', { id: editHintId, className: 'dsh-chat-branches-sr-only' }, reason) : null,
              open ? h('dialog', {
                ref: dialogRef,
                className: 'dsh-chat-branches-dialog',
                'aria-labelledby': titleId,
                onCancel: function (event) { event.preventDefault(); closeDialog() },
                onClick: function (event) { if (event.target === event.currentTarget) closeDialog() },
              }, h('form', { className: 'dsh-chat-branches-form', onSubmit: submit, 'aria-busy': busy ? 'true' : undefined },
                h('div', { className: 'dsh-chat-branches-head' },
                  h('h2', { id: titleId, className: 'dsh-chat-branches-title' }, t('dialogTitle')),
                  h('button', { type: 'button', className: 'dsh-chat-branches-close', 'aria-label': t('close'), title: t('close'), disabled: busy, onClick: closeDialog }, Icon('close'))),
                h('p', { className: 'dsh-chat-branches-hint' }, t('dialogHint')),
                h('label', { className: 'dsh-chat-branches-label', htmlFor: textareaId }, t('editedLabel')),
                h('textarea', {
                  ref: textareaRef,
                  id: textareaId,
                  className: 'dsh-chat-branches-textarea',
                  value: draft,
                  onChange: function (event) { setDraft(event.target.value); if (error) setError('') },
                  readOnly: busy,
                  autoFocus: true,
                  rows: 6,
                  'aria-invalid': error ? 'true' : undefined,
                  'aria-describedby': error ? errorId : undefined,
                }),
                error ? h('div', { id: errorId, className: 'dsh-chat-branches-error', role: 'alert' }, error) : null,
                h('div', { className: 'dsh-chat-branches-buttons' },
                  h('button', { type: 'button', className: 'dsh-chat-branches-btn dsh-chat-branches-btn-secondary', disabled: busy, onClick: closeDialog }, t('cancel')),
                  h('button', { type: 'submit', className: 'dsh-chat-branches-btn dsh-chat-branches-btn-primary', disabled: busy }, busy ? t('sending') : t('send')))))
              : null,
              h('span', { ref: scopeRef, className: 'dsh-chat-branches-sr-only', 'aria-hidden': true }))
          }

          function RetryAndPager(props) {
            var t = makeT(props.t)
            var chat = props.useChat(function (snapshot) { return snapshot })
            var registry = useRegistry()
            var running = props.useSession(function (s) { return s.running || s.pendingSubmissions.length > 0 })
            var ready = props.useSession(function (s) { return s.openState === 'open' })
            var promptAllowed = props.useAccess('session/prompt')
            var scopeRef = useVisibilityAnchor(props.sessionId, chat)
            var busyState = React.useState(false)
            var busy = busyState[0]
            var setBusy = busyState[1]
            var errorState = React.useState('')
            var error = errorState[0]
            var setError = errorState[1]
            var hintId = React.useId()

            var state = stateFor(registry, props.sessionId)
            var humans = visibleHumanNodes(chat, props.sessionId, registry)
            var ordinal = ordinalOfHuman(humans, props.messageId)
            var humanIndex = ordinal - 1
            var targetSeq = humanIndex >= 0 ? humans[humanIndex].data.seq : undefined
            var group = state !== null && ordinal > 0 ? state.groups[String(ordinal)] : undefined
            var members = group && Array.isArray(group.members) ? group.members : []
            var index = activeMemberIndex(state, members)
            var showPager = members.length > 1 && index >= 0
            var historical = state !== null && state.activeId !== state.liveId
            var ambiguous = props.ambiguous === true
            var unsupported = ambiguous || props.hasNonText || !props.text || props.text.trim() === '' || props.turnNo === undefined || targetSeq === undefined
            var blocked = busy || !ready || running || promptAllowed === false || unsupported || historical
            var unsupportedReason = ambiguous ? t('ambiguousHint') : t('attachmentsHint')
            var reason = unsupported ? unsupportedReason : !ready ? t('unavailableHint') : promptAllowed === false ? t('accessHint') : (running || busy) ? t('busyHint') : historical ? t('earlierAnswerHint') : t('retryLabel')

            async function retry() {
              if (blocked) return
              setBusy(true)
              setError('')
              try {
                await rewriteInPlace({
                  sessionId: props.sessionId,
                  turnNo: props.turnNo,
                  ordinal: ordinal,
                  seq: targetSeq,
                  text: props.text,
                  maxBeforeTurn: highestRawTurn(chat),
                })
                setBusy(false)
              } catch (failure) {
                setBusy(false)
                setError(localizedError(t, failure))
              }
            }

            function go(offset) {
              if (!showPager) return
              var nextIndex = index + offset
              if (nextIndex < 0 || nextIndex >= members.length) return
              setActiveRevision(props.sessionId, members[nextIndex])
            }

            var pager = showPager ? h('span', { className: 'dsh-chat-branches-pager', role: 'group', 'aria-label': t('answersLabel') },
              h('button', { type: 'button', className: 'dsh-chat-branches-action dsh-chat-branches-page', 'aria-label': t('previousAnswer'), title: t('previousAnswer'), 'aria-disabled': index <= 0 ? 'true' : undefined, onClick: function () { if (index > 0) go(-1) } }, Icon('previous')),
              h('span', { className: 'dsh-chat-branches-count', 'aria-live': 'polite', 'aria-label': t('answerPosition', { index: index + 1, total: members.length }) }, (index + 1) + ' / ' + members.length),
              h('button', { type: 'button', className: 'dsh-chat-branches-action dsh-chat-branches-page', 'aria-label': t('nextAnswer'), title: t('nextAnswer'), 'aria-disabled': index >= members.length - 1 ? 'true' : undefined, onClick: function () { if (index < members.length - 1) go(1) } }, Icon('next'))) : null

            return h('div', { className: 'dsh-chat-branches-actions' + (props.fallback ? ' dsh-chat-branches-tail' : '') },
              h('span', { ref: scopeRef, className: 'dsh-chat-branches-sr-only', 'aria-hidden': true }),
              h('button', {
                type: 'button',
                className: 'dsh-chat-branches-action',
                'aria-label': t('retryLabel'),
                title: reason,
                'aria-disabled': blocked ? 'true' : undefined,
                'aria-busy': busy ? 'true' : undefined,
                'aria-describedby': blocked ? hintId : undefined,
                onClick: retry,
              }, Icon('retry')),
              pager,
              error ? h('span', { className: 'dsh-chat-branches-inline-error', role: 'alert', title: error }, error) : null,
              blocked ? h('span', { id: hintId, className: 'dsh-chat-branches-sr-only' }, reason) : null)
          }

          function AssistantActions(props) {
            var chat = props.useChat(function (snapshot) { return snapshot })
            var info = React.useMemo(function () {
              if (!chat || !chat.nodes) return null
              var nodes = Array.from(chat.nodes.values())
              var assistant = nodes.find(function (node) {
                return node && node.kind === 'assistant-step' && node.data && node.data.finalNode && node.data.finalNode.messageId === props.messageId
              })
              if (!assistant) return null
              return findHumanForTurn(chat, assistant.data.turn)
            }, [chat, props.messageId])
            if (info === null) return null
            return h(RetryAndPager, Object.assign({}, props, info, { fallback: false }))
          }

          function TurnTailActions(props) {
            var chat = props.useChat(function (snapshot) { return snapshot })
            var tailData = React.useMemo(function () {
              if (!chat || !chat.nodes) return null
              var tail = Array.from(chat.nodes.values()).find(function (node) {
                return node && node.kind === 'turn-tail' && node.data && node.data.turn === props.turn.turn
              })
              if (!tail) return null
              if (tail.data.closing !== null && tail.data.closing && tail.data.closing.finalNode && tail.data.closing.finalNode.messageId !== undefined) return null
              return tail.data
            }, [chat, props.turn])
            var info = React.useMemo(function () { return findHumanForTurn(chat, props.turn.turn) }, [chat, props.turn])
            if (tailData === null || info === null) return null
            return h(RetryAndPager, Object.assign({}, props, info, { fallback: true }))
          }

          ctx.slots.inject('conversation.chat.user-actions', function () {
            return ctx.slots.register({ name: 'conversation.chat.user-actions', id: 'dsh-chat-branches.edit', locale: NS }, UserEditActions)
          })
          ctx.slots.inject('conversation.chat.assistant-actions', function () {
            return ctx.slots.register({ name: 'conversation.chat.assistant-actions', id: 'dsh-chat-branches.retry', locale: NS }, AssistantActions)
          })
          ctx.slots.inject('conversation.chat.turnTail', function () {
            return ctx.slots.register({ name: 'conversation.chat.turnTail', id: 'dsh-chat-branches.tail-fallback', locale: NS }, TurnTailActions)
          })
          ctx.slots.inject('conversation.chat.commandview', function () {
            return ctx.slots.register({ name: 'conversation.chat.commandview', key: 'chat-branches-rewrite' }, function () { return null })
          })
          ctx.slots.inject('conversation.chat.node', function () {
            return ctx.slots.register({ name: 'conversation.chat.node', key: 'inherited-history', priority: -10, locale: 'chat' }, InheritedHistoryNodeView)
          })
        },
      }
    },
  })
})()
