import { getModules } from '@valenced/modules/finders'
import { withName } from '@valenced/modules/finders/filters'
import { instead } from '@valenced/patcher'
import { getCutoff, getMessageTimestampMs, registerChatManager } from './shared'
import type { PluginCleanupApi } from '@valenced/plugins/types'
import type { ChatManagerInstance } from './shared'

interface BasicMessage {
	id: string
	authorId?: string
	channelId: string
	timestamp?: unknown
}

interface MessageRow {
	type: number
	id?: string
	text?: string
	timestamp?: unknown
	isBeforeNewMessages?: boolean
	content?: MessageRow[]
	message?: BasicMessage
}

interface ChatManager {
	prototype: ChatManagerInstance & {
		createRow(row: MessageRow): void
		updateRow?: (row: MessageRow) => void
	}
}

interface ChatManagerWithUpdateRow extends ChatManagerInstance {
	createRow(row: MessageRow): void
	updateRow(row: MessageRow): void
}

const MESSAGE_ROW_TYPE = 1
const BLOCKED_ROW_TYPE = 2
const SEPARATOR_ROW_TYPE = 3
const IGNORED_ROW_TYPE = 6

// 36h safety margin when comparing parsed calendar date strings across timezones
const DATE_SEPARATOR_MARGIN_MS = 36 * 60 * 60 * 1000

const managerChannels = new WeakMap<object, string>()

function isMessageHidden(message?: BasicMessage): boolean {
	if (!message?.channelId) return false
	const cutoff = getCutoff(message.channelId)
	if (cutoff === undefined) return false

	const ts = getMessageTimestampMs(message)
	return ts !== null && ts <= cutoff
}

function isStaleSeparator(
	row: MessageRow,
	manager: ChatManagerInstance,
): boolean {
	if (row.isBeforeNewMessages) return false

	const channelId = manager.channelId ?? managerChannels.get(manager)
	const cutoff = getCutoff(channelId)
	if (cutoff === undefined) return false

	if (row.id || row.timestamp !== undefined) {
		const ts = getMessageTimestampMs({
			id: row.id,
			timestamp: row.timestamp,
		})
		if (ts !== null) return ts <= cutoff
	}

	if (typeof row.text === 'string' && row.text.trim().length > 0) {
		const parsed = Date.parse(row.text)
		if (Number.isFinite(parsed) && parsed + DATE_SEPARATOR_MARGIN_MS < cutoff) {
			return true
		}
	}

	return false
}

function trackManager(manager: ChatManagerInstance, channelId?: string) {
	const resolved = channelId ?? manager.channelId
	if (!resolved) return
	managerChannels.set(manager, resolved)
	registerChatManager(resolved, manager)
}

function filterRow(
	row: MessageRow | undefined,
	manager: ChatManagerInstance,
): { skip: true } | { skip: false; row: MessageRow | undefined } {
	if (!row || typeof row !== 'object') {
		return { skip: false, row }
	}

	switch (row.type) {
		case MESSAGE_ROW_TYPE: {
			if (row.message?.channelId) {
				trackManager(manager, row.message.channelId)
			}
			if (isMessageHidden(row.message)) {
				return { skip: true }
			}
			return { skip: false, row }
		}

		case BLOCKED_ROW_TYPE:
		case IGNORED_ROW_TYPE: {
			const items = row.content
			if (!Array.isArray(items) || items.length === 0) {
				return { skip: false, row }
			}

			const firstChannelId = items[0]?.message?.channelId
			if (firstChannelId) {
				trackManager(manager, firstChannelId)
			}

			const visible = items.filter(item => !isMessageHidden(item?.message))
			if (visible.length === 0) {
				return { skip: true }
			}
			if (visible.length !== items.length) {
				return { skip: false, row: { ...row, content: visible } }
			}
			return { skip: false, row }
		}

		case SEPARATOR_ROW_TYPE: {
			if (isStaleSeparator(row, manager)) {
				return { skip: true }
			}
			return { skip: false, row }
		}

		default:
			return { skip: false, row }
	}
}

export function patchChatManager(cleanup: PluginCleanupApi): () => void {
	return getModules(withName<ChatManager>('ChatManager'), ChatManager => {
		cleanup(
			instead(ChatManager.prototype, 'createRow', function (args, orig) {
				const manager = this as ChatManagerInstance
				const result = filterRow(args[0], manager)
				if (result.skip) return

				if (result.row !== args[0]) {
					const nextArgs = [...args] as [MessageRow]
					nextArgs[0] = result.row!
					return Reflect.apply(orig, this, nextArgs)
				}

				return Reflect.apply(orig, this, args)
			}),
		)

		if (typeof ChatManager.prototype.updateRow === 'function') {
			const proto = ChatManager.prototype as ChatManagerWithUpdateRow
			cleanup(
				instead(proto, 'updateRow', function (args, orig) {
					const manager = this as ChatManagerInstance
					const result = filterRow(args[0], manager)
					if (result.skip) return

					if (result.row !== args[0]) {
						const nextArgs = [...args] as [MessageRow]
						nextArgs[0] = result.row!
						return Reflect.apply(orig, this, nextArgs)
					}

					return Reflect.apply(orig, this, args)
				}),
			)
		}
	})
}
