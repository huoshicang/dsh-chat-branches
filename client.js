(function () {
  'use strict'

  var STORAGE_KEY = 'dsh-chat-branches:v2'

  function emptyRegistry() {
    return { version: 2, groups: {}, bySession: {}, hiddenHistory: {} }
  }

  function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
  }

  function isBranchKey(key) {
    return /^turn:\d+$/.test(key)
  }

  function branchKey(turnNo) {
    return 'turn:' + String(turnNo)
  }

  function normalizeRegistry(value) {
    var result = emptyRegistry()
    if (!isRecord(value) || value.version !== 2) return result

    if (isRecord(value.groups)) {
      Object.keys(value.groups).forEach(function (key) {
        var group = value.groups[key]
        if (!isRecord(group) || typeof group.id !== 'string' || !Array.isArray(group.members)) return
        var members = []
        group.members.forEach(function (member) {
          if (typeof member === 'string' && member.length > 0 && members.indexOf(member) < 0) members.push(member)
        })
        if (members.length < 2) return
        result.groups[key] = {
          id: group.id,
          createdAt: typeof group.createdAt === 'number' && isFinite(group.createdAt) ? group.createdAt : 0,
          members: members,
        }
      })
    }

    if (isRecord(value.bySession)) {
      Object.keys(value.bySession).forEach(function (sessionId) {
        var mapping = value.bySession[sessionId]
        if (!isRecord(mapping)) return
        Object.keys(mapping).forEach(function (key) {
          var groupId = mapping[key]
          if (!isBranchKey(key) || typeof groupId !== 'string') return
          var group = result.groups[groupId]
          if (group === undefined || group.members.indexOf(sessionId) < 0) return
          if (!isRecord(result.bySession[sessionId])) result.bySession[sessionId] = {}
          result.bySession[sessionId][key] = groupId
        })
      })
    }

    if (isRecord(value.hiddenHistory)) {
      Object.keys(value.hiddenHistory).forEach(function (sessionId) {
        if (sessionId.length > 0 && value.hiddenHistory[sessionId] === true) result.hiddenHistory[sessionId] = true
      })
    } else {
      // v2 registries written before hiddenHistory existed already contain our branch sessions.
      // Treat every member as one answer-switch surface so their old inherited-history rows vanish too.
      Object.keys(result.groups).forEach(function (groupId) {
        result.groups[groupId].members.forEach(function (member) { result.hiddenHistory[member] = true })
      })
    }
    return result
  }

  var registry = emptyRegistry()
  try {
    var savedRegistry = window.localStorage.getItem(STORAGE_KEY)
    if (savedRegistry !== null) registry = normalizeRegistry(JSON.parse(savedRegistry))
  } catch (error) {}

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
  }

  function refreshRegistry() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY)
      var next = raw === null ? emptyRegistry() : normalizeRegistry(JSON.parse(raw))
      var changed = JSON.stringify(registry) !== JSON.stringify(next)
      registry = next
      if (changed) registryListeners.forEach(function (listener) { listener() })
    } catch (error) {}
  }

  function recordBranch(sourceSessionId, turnNo, childSessionId) {
    var current = registry
    var groups = Object.assign({}, current.groups)
    var bySession = Object.assign({}, current.bySession)
    var key = branchKey(turnNo)
    var sourceMap = isRecord(bySession[sourceSessionId]) ? bySession[sourceSessionId] : {}
    var groupId = sourceMap[key]
    var group = typeof groupId === 'string' ? groups[groupId] : undefined

    if (group === undefined) {
      groupId = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
      group = { id: groupId, createdAt: Date.now(), members: [sourceSessionId] }
    }

    var members = group.members.slice()
    if (members.indexOf(sourceSessionId) < 0) members.push(sourceSessionId)
    if (members.indexOf(childSessionId) < 0) members.push(childSessionId)
    groups[groupId] = { id: group.id, createdAt: group.createdAt, members: members }

    bySession[sourceSessionId] = Object.assign({}, sourceMap, { [key]: groupId })
    bySession[childSessionId] = Object.assign({}, isRecord(bySession[childSessionId]) ? bySession[childSessionId] : {}, { [key]: groupId })
    var hiddenHistory = Object.assign({}, current.hiddenHistory)
    hiddenHistory[sourceSessionId] = true
    hiddenHistory[childSessionId] = true
    publishRegistry({ version: 2, groups: groups, bySession: bySession, hiddenHistory: hiddenHistory })
    return groupId
  }

  function getBranchGroup(current, sessionId, turnNo) {
    var mapping = current.bySession[sessionId]
    if (!isRecord(mapping)) return null
    var groupId = mapping[branchKey(turnNo)]
    if (typeof groupId !== 'string') return null
    var group = current.groups[groupId]
    if (!isRecord(group) || !Array.isArray(group.members) || group.members.indexOf(sessionId) < 0) return null
    return group
  }

  /** Keep only members still present in the Host session catalog. */
  function pruneRegistry(current, liveSessionIds) {
    var next = emptyRegistry()
    Object.keys(current.hiddenHistory || {}).forEach(function (sessionId) {
      if (current.hiddenHistory[sessionId] === true && liveSessionIds.has(sessionId)) next.hiddenHistory[sessionId] = true
    })
    Object.keys(current.groups).forEach(function (key) {
      var group = current.groups[key]
      var members = group.members.filter(function (member) { return liveSessionIds.has(member) })
      if (members.length < 2) return
      next.groups[key] = { id: group.id, createdAt: group.createdAt, members: members }
    })
    Object.keys(current.bySession).forEach(function (sessionId) {
      var mapping = current.bySession[sessionId]
      Object.keys(mapping).forEach(function (key) {
        var groupId = mapping[key]
        var group = next.groups[groupId]
        if (group === undefined || group.members.indexOf(sessionId) < 0 || !liveSessionIds.has(sessionId)) return
        if (!isRecord(next.bySession[sessionId])) next.bySession[sessionId] = {}
        next.bySession[sessionId][key] = groupId
      })
    })
    return JSON.stringify(next) === JSON.stringify(current) ? current : next
  }

  function branchError(key, message) {
    var error = new Error(message || key)
    error.userKey = key
    return error
  }

  /** Locate the last safe completed-prefix boundary before the target turn. */
  function safeForkBoundary(entries, turnNo, hasMore) {
    var bySeq = new Map()
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i]
      if (!entry || entry.type !== 'event' || !entry.event || typeof entry.event.seq !== 'number') continue
      bySeq.set(entry.event.seq, entry.event)
    }
    var events = Array.from(bySeq.values()).sort(function (a, b) { return a.seq - b.seq })
    var targetStart = events.find(function (event) {
      return event.type === 'turn/start' && event.data && event.data.turn === turnNo
    })
    if (targetStart === undefined) {
      throw branchError('boundaryUnavailable', 'The start of the target turn is not loaded.')
    }

    var before = events.filter(function (event) { return event.seq < targetStart.seq })
    var previousEndIndex = -1
    for (var j = before.length - 1; j >= 0; j--) {
      if (before[j].type === 'turn/end') { previousEndIndex = j; break }
    }
    if (previousEndIndex < 0 && hasMore) {
      throw branchError('boundaryUnavailable', 'The previous completed turn is not loaded.')
    }

    var boundary = previousEndIndex >= 0 ? before[previousEndIndex].seq : null
    var scan = previousEndIndex >= 0 ? before.slice(previousEndIndex + 1) : before
    for (var k = 0; k < scan.length; k++) {
      var event = scan[k]
      var stopsPrefix = event.type === 'turn/start'
        || event.type === 'agent/inbox/spliced'
        || (event.type === 'user/message' && event.surfaceOp === 'append')
      if (stopsPrefix) break
      boundary = event.seq
    }
    if (boundary === null) {
      throw branchError('boundaryUnavailable', 'No safe completed prefix precedes this message.')
    }
    return boundary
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
        inject: ['slots', 'sessions', 'uiWorkspace', 'locale'],
        apply: function (ctx) {
          var sessions = ctx.get('sessions')
          var uiWorkspace = ctx.get('uiWorkspace')

          ctx.effect(function () { return ctx.locale.register(NS, { zh: zh, en: en }) })

          ctx.effect(function () {
            var style = document.createElement('style')
            style.setAttribute('data-dsh-chat-branches', 'style')
            style.textContent = CSS
            document.head.appendChild(style)
            return function () { style.remove() }
          })

          ctx.effect(function () {
            var onStorage = function (event) { if (event.key === STORAGE_KEY) refreshRegistry() }
            window.addEventListener('storage', onStorage)
            return function () { window.removeEventListener('storage', onStorage) }
          })

          ctx.effect(function () {
            var syncMembership = function () {
              var state = sessions.list.getSnapshot()
              if (!state || state.phase !== 'ready' || !Array.isArray(state.ids)) return
              var next = pruneRegistry(registry, new Set(state.ids))
              if (next !== registry) publishRegistry(next)
            }
            syncMembership()
            return sessions.list.subscribe(syncMembership)
          })

          async function createBranch(input) {
            return sessions.using(input.sessionId, { source: 'chat-branches' }, async function (ref) {
              await ref.ready
              var eventWindow = ref.binding.eventSource.getSnapshot()
              var boundary = safeForkBoundary(eventWindow.entries, input.turnNo, eventWindow.hasMore)
              var childId = await uiWorkspace.forkSession(input.sessionId, undefined, { atSeq: boundary })
              var result = await sessions.using(childId, { source: 'chat-branches' }, async function (child) {
                await child.ready
                return child.binding.session.prompt([{ type: 'text', text: input.text }], 'queue')
              })
              if (!result || result.ok !== true) {
                var reason = result && result.error && result.error.message ? result.error.message : 'Prompt was not accepted.'
                throw new Error(reason)
              }
              recordBranch(input.sessionId, input.turnNo, childId)
              uiWorkspace.openSession(childId)
              return childId
            })
          }

          function useRegistry() {
            return React.useSyncExternalStore(subscribeRegistry, getRegistry, getRegistry)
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

          function UserEditActions(props) {
            var t = makeT(props.t)
            var chat = props.useChat(function (snapshot) { return snapshot })
            var registry = useRegistry()
            var running = props.useSession(function (s) { return s.running || s.pendingSubmissions.length > 0 })
            var ready = props.useSession(function (s) { return s.openState === 'open' })
            var forkAllowed = props.useAccess('session/fork')
            var promptAllowed = props.useAccess('session/prompt')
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

            var info = React.useMemo(function () {
              var humans = humanUserNodes(chat)
              for (var i = 0; i < humans.length; i++) {
                if (humans[i].data.messageId === props.messageId) return describeHuman(humans[i])
              }
              return null
            }, [chat, props.messageId])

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
            var blocked = busy || !ready || running || forkAllowed === false || promptAllowed === false || unsupported
            var reason = unsupported ? t('attachmentsHint') : !ready ? t('unavailableHint') : (forkAllowed === false || promptAllowed === false) ? t('accessHint') : (running || busy) ? t('busyHint') : t('editLabel')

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
              if (busy) return
              if (draft.trim() === '') { setError(t('emptyError')); return }
              if (draft === info.text) { setError(t('unchangedError')); return }
              setBusy(true)
              setError('')
              try {
                await createBranch({ sessionId: props.sessionId, turnNo: info.turnNo, text: draft })
                setBusy(false)
                setOpen(false)
              } catch (error) {
                setBusy(false)
                setError(localizedError(t, error))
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
              : null)
          }

          function RetryAndPager(props) {
            var t = makeT(props.t)
            var registry = useRegistry()
            var running = props.useSession(function (s) { return s.running || s.pendingSubmissions.length > 0 })
            var ready = props.useSession(function (s) { return s.openState === 'open' })
            var forkAllowed = props.useAccess('session/fork')
            var promptAllowed = props.useAccess('session/prompt')
            var busyState = React.useState(false)
            var busy = busyState[0]
            var setBusy = busyState[1]
            var errorState = React.useState('')
            var error = errorState[0]
            var setError = errorState[1]
            var hintId = React.useId()

            var group = getBranchGroup(registry, props.sessionId, props.turnNo)
            var members = group ? group.members : []
            var index = members.indexOf(props.sessionId)
            var ambiguous = props.ambiguous === true
            var unsupported = ambiguous || props.hasNonText || !props.text || props.text.trim() === '' || props.turnNo === undefined
            var blocked = busy || !ready || running || forkAllowed === false || promptAllowed === false || unsupported
            var unsupportedReason = ambiguous ? t('ambiguousHint') : t('attachmentsHint')
            var reason = unsupported ? unsupportedReason : !ready ? t('unavailableHint') : (forkAllowed === false || promptAllowed === false) ? t('accessHint') : (running || busy) ? t('busyHint') : t('retryLabel')

            async function retry() {
              if (blocked) return
              setBusy(true)
              setError('')
              try {
                await createBranch({ sessionId: props.sessionId, turnNo: props.turnNo, text: props.text })
                setBusy(false)
              } catch (error) {
                setBusy(false)
                setError(localizedError(t, error))
              }
            }

            function go(offset) {
              if (index < 0) return
              var next = members[index + offset]
              if (next === undefined || next === props.sessionId) return
              try { uiWorkspace.openSession(next) } catch (error) { setError(localizedError(t, error)) }
            }

            var pager = index >= 0 && members.length > 1 ? h('span', { className: 'dsh-chat-branches-pager', role: 'group', 'aria-label': t('answersLabel') },
              h('button', { type: 'button', className: 'dsh-chat-branches-action dsh-chat-branches-page', 'aria-label': t('previousAnswer'), title: t('previousAnswer'), 'aria-disabled': index <= 0 ? 'true' : undefined, onClick: function () { if (index > 0) go(-1) } }, Icon('previous')),
              h('span', { className: 'dsh-chat-branches-count', 'aria-live': 'polite', 'aria-label': t('answerPosition', { index: index + 1, total: members.length }) }, (index + 1) + ' / ' + members.length),
              h('button', { type: 'button', className: 'dsh-chat-branches-action dsh-chat-branches-page', 'aria-label': t('nextAnswer'), title: t('nextAnswer'), 'aria-disabled': index >= members.length - 1 ? 'true' : undefined, onClick: function () { if (index < members.length - 1) go(1) } }, Icon('next'))) : null

            return h('div', { className: 'dsh-chat-branches-actions' + (props.fallback ? ' dsh-chat-branches-tail' : '') },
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
            var t = makeT(props.t)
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
            var t = makeT(props.t)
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
            return ctx.slots.register({
              name: 'conversation.chat.user-actions',
              id: 'dsh-chat-branches.edit',
              locale: NS,
            }, UserEditActions)
          })
          ctx.slots.inject('conversation.chat.assistant-actions', function () {
            return ctx.slots.register({
              name: 'conversation.chat.assistant-actions',
              id: 'dsh-chat-branches.retry',
              locale: NS,
            }, AssistantActions)
          })
          ctx.slots.inject('conversation.chat.turnTail', function () {
            return ctx.slots.register({
              name: 'conversation.chat.turnTail',
              id: 'dsh-chat-branches.tail-fallback',
              locale: NS,
            }, TurnTailActions)
          })
          // Edits and retries keep the preceding messages. The supported keyed-slot
          // fallback hides DSH's inherited-history divider only for those answer-switch
          // surfaces; every other forked conversation retains the built-in divider.
          ctx.slots.inject('conversation.chat.node', function () {
            return ctx.slots.register({
              name: 'conversation.chat.node',
              key: 'inherited-history',
              priority: -10,
              locale: 'chat',
            }, InheritedHistoryNodeView)
          })
        },
      }
    },
  })
})()
