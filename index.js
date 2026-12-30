/**
 * Host half of the chat-branches bundle.
 *
 * Rewrites the active model context in place and asks the same Agent for a fresh
 * answer. Chat keeps one Session: the superseded raw append events remain in the
 * durable log, while a positional surface replacement hides them from the model.
 */
import { randomUUID } from 'node:crypto'

export const name = 'chat-branches'
export const inject = ['commands']

const COMMAND_NAME = 'chat-branches-rewrite'
const MAX_INPUT = 8 * 1024 * 1024

function textMessage(text) {
  return { id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function apply(ctx) {
  ctx.commands.register({
    name: COMMAND_NAME,
    description: 'Rewrite the current conversation context in place',
    recordInput: false,
    handler(invocation) {
      let request
      try {
        if (invocation.rawInput.length > MAX_INPUT) return { kind: 'error', text: 'Message is too long to rewrite.' }
        request = JSON.parse(invocation.rawInput.trim())
      } catch {
        return { kind: 'error', text: 'Invalid rewrite request.' }
      }
      if (!isPlainObject(request) || typeof request.text !== 'string' || request.text.trim() === '' || !Number.isSafeInteger(request.seq) || request.seq < 0) {
        return { kind: 'error', text: 'Invalid message or replacement text.' }
      }
      const agent = invocation.agent
      const session = agent.session
      // A turn may be between idle observations while events still settle. Refuse rather than race it.
      if (agent.status !== 'idle' || agent.inbox.nextTurn.length > 0 || agent.inbox.nextStep.length > 0) {
        return { kind: 'error', text: 'Finish or stop the current turn before editing or retrying.' }
      }
      const nodes = session.surface.nodes
      const start = nodes.indexOf(request.seq)
      if (start <= 0 || start >= nodes.length) {
        return { kind: 'error', text: 'This message is no longer the latest editable context. Switch to the newest answer and try again.' }
      }
      const event = session.eventAt(request.seq)
      if (!event || event.type !== 'user/message' || event.data === undefined || event.surfaceOp !== 'append') {
        return { kind: 'error', text: 'The selected event is not an ordinary user message.' }
      }
      // Only text from the rendered message is editable. Multimodal blocks are left untouched by the UI.
      const blocks = event.data.content
      if (!Array.isArray(blocks) || blocks.length === 0 || blocks.some(block => !block || block.type !== 'text')) {
        return { kind: 'error', text: 'Only plain-text messages can be edited or retried here.' }
      }
      const shadowed = nodes.slice(start)
      // A user/message replacement is the one surface carrier that may stand outside an
      // open turn and step. Official Chat does not render non-compaction replacement
      // user messages, so this placeholder hides the superseded model context without
      // adding a visible bubble. The ordinary followup below supplies the edited bubble.
      const replacement = { id: randomUUID(), role: 'user', content: [], source: { kind: 'user' } }
      try {
        // Remove the selected user message and everything after it from the model-visible
        // surface. The raw transcript stays intact and the client controls which visual
        // answer is active.
        session.append('user/message', replacement, {
          surfaceOp: { op: 'replace', startSeq: shadowed[0], endSeq: shadowed[shadowed.length - 1] },
          sourceEventSeqs: shadowed,
        })
      } catch (error) {
        return { kind: 'error', text: 'Could not rewrite the conversation context: ' + (error && error.message ? error.message : String(error)) }
      }
      try {
        // Ordinary user source, not runtime-context: this is a real replacement user turn
        // in the same Session and receives a fresh answer from the same Agent.
        agent.followup(textMessage(request.text))
      } catch (error) {
        return { kind: 'error', text: 'Context was rewritten, but the fresh answer could not start: ' + (error && error.message ? error.message : String(error)) }
      }
      return { kind: 'success', text: '已重新生成回答 / Regenerating answer' }
    },
  })
}
