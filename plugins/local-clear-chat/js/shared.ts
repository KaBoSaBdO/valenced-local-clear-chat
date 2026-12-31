import { ToastActionCreators } from '@valenced/discord/actions'
import { Stores } from '@valenced/discord/flux'
import { lookupGeneratedIconComponent } from '@valenced/utils/discord'
import type { DiscordModules } from '@valenced/discord/types'
import type { JsonStorage } from '@valenced/json-storage'

export interface LocalClearChatStorage {
	/** Map of channelId -> cutoff timestamp in milliseconds (messages <= cutoff are hidden locally) */
	cutoffs: Record<string, number>
}

export const DefaultStorage: LocalClearChatStorage = {
	cutoffs: {},
}

export interface ChatManagerInstance {
	channelId?: string
	reload?: () => void
	refresh?: () => void
	forceUpdate?: () => void
}

interface ChannelUser {
	id: string
	username?: string
	globalName?: string | null
	global_name?: string | null
}

interface DiscordChannel {
	id: string
	name?: string | null
	type?: number
	recipients?: string[]
	rawRecipients?: ChannelUser[]
}

interface MessageLike {
	id?: string
	timestamp?: unknown
	channelId?: string
	channel_id?: string
}

interface ChannelMessagesCollection {
	_array?: MessageLike[]
	toArray?: () => MessageLike[]
	last?: () => MessageLike | undefined
}

type MessageStoreType = DiscordModules.Flux.Store<{
	getMessage(channelId: string, messageId: string): MessageLike | undefined
	getMessages(channelId: string): ChannelMessagesCollection | undefined
}>

type ChannelStoreType = DiscordModules.Flux.Store<{
	getChannel(channelId: string): DiscordChannel | undefined
}>

type UserStoreType = DiscordModules.Flux.Store<{
	getUser(userId: string): ChannelUser | undefined
}>

type SelectedChannelStoreType = DiscordModules.Flux.Store<{
	getChannelId(): string | undefined
	getCurrentlySelectedChannelId?(): string | undefined
}>

const DISCORD_EPOCH = 1420070400000n

let activeStorage: JsonStorage<LocalClearChatStorage> | undefined
let cutoffsCache: Record<string, number> = {}
const activeManagers = new Map<string, ChatManagerInstance>()

export function bindStorage(storage: JsonStorage<LocalClearChatStorage>) {
	activeStorage = storage
	syncCutoffsFromStorage()
}

export function unbindStorage() {
	activeStorage = undefined
	cutoffsCache = {}
	activeManagers.clear()
}

export function syncCutoffsFromStorage() {
	const raw = activeStorage?.cache?.cutoffs
	if (raw && typeof raw === 'object') {
		const sanitized: Record<string, number> = {}
		for (const [channelId, ts] of Object.entries(raw)) {
			if (typeof ts === 'number' && Number.isFinite(ts)) {
				sanitized[channelId] = ts
			}
		}
		cutoffsCache = sanitized
	} else {
		cutoffsCache = {}
	}
}

export function getCutoffs(): Record<string, number> {
	return cutoffsCache
}

export function getCutoff(channelId?: string): number | undefined {
	if (!channelId) return undefined
	return cutoffsCache[channelId]
}

export async function setChannelCutoff(
	channelId: string,
	cutoffMs: number,
): Promise<void> {
	const next: Record<string, number> = {
		...cutoffsCache,
		[channelId]: cutoffMs,
	}
	cutoffsCache = next

	if (activeStorage) {
		await activeStorage.set({ cutoffs: next }, true)
	}
}

export async function restoreChannelCutoff(
	channelId: string,
	storageOverride?: JsonStorage<LocalClearChatStorage>,
): Promise<boolean> {
	const targetStorage = storageOverride ?? activeStorage
	const current = activeStorage
		? cutoffsCache
		: (targetStorage?.cache?.cutoffs ?? {})

	if (!(channelId in current)) return false

	const next: Record<string, number> = {}
	for (const [id, ts] of Object.entries(current)) {
		if (id !== channelId && typeof ts === 'number' && Number.isFinite(ts)) {
			next[id] = ts
		}
	}
	if (activeStorage) cutoffsCache = next

	if (targetStorage) {
		await targetStorage.set({ cutoffs: next }, true)
	}

	return true
}

export async function restoreAllCutoffs(
	storageOverride?: JsonStorage<LocalClearChatStorage>,
): Promise<string[]> {
	const targetStorage = storageOverride ?? activeStorage
	const current = activeStorage
		? cutoffsCache
		: (targetStorage?.cache?.cutoffs ?? {})
	const restoredIds = Object.keys(current)
	if (activeStorage) cutoffsCache = {}

	if (targetStorage) {
		await targetStorage.set({ cutoffs: {} }, true)
	}

	return restoredIds
}

export function registerChatManager(
	channelId: string,
	manager: ChatManagerInstance,
) {
	activeManagers.set(channelId, manager)
}

export function getCurrentChannelId(): string | undefined {
	try {
		const SelectedChannelStore = Stores.SelectedChannelStore as
			| SelectedChannelStoreType
			| undefined
		return (
			SelectedChannelStore?.getChannelId?.() ??
			SelectedChannelStore?.getCurrentlySelectedChannelId?.()
		)
	} catch {
		return undefined
	}
}

/**
 * Extracts a message's creation timestamp in ms using its Discord Snowflake ID first,
 * falling back to `message.timestamp` or MessageStore lookup if needed.
 */
export function getMessageTimestampMs(message?: MessageLike): number | null {
	if (!message) return null

	if (typeof message.id === 'string' && /^\d{17,20}$/.test(message.id)) {
		try {
			const ts = Number((BigInt(message.id) >> 22n) + DISCORD_EPOCH)
			if (Number.isFinite(ts) && ts > 1420070400000) return ts
		} catch {}
	}

	const rawTs = message.timestamp
	if (typeof rawTs === 'number' && Number.isFinite(rawTs)) return rawTs
	if (typeof rawTs === 'string') {
		const parsed = Date.parse(rawTs)
		if (Number.isFinite(parsed)) return parsed
	}
	if (rawTs && typeof rawTs === 'object') {
		const obj = rawTs as {
			getTime?: () => number
			valueOf?: () => unknown
		}
		if (typeof obj.getTime === 'function') {
			const t = obj.getTime()
			if (Number.isFinite(t)) return t
		}
		if (typeof obj.valueOf === 'function') {
			const v = obj.valueOf()
			if (typeof v === 'number' && Number.isFinite(v)) return v
		}
	}

	const channelId = message.channelId ?? message.channel_id
	if (channelId && message.id) {
		try {
			const MessageStore = Stores.MessageStore as MessageStoreType | undefined
			const stored = MessageStore?.getMessage?.(channelId, message.id)
			if (stored && stored !== message) {
				return getMessageTimestampMs({
					id: stored.id,
					timestamp: stored.timestamp,
				})
			}
		} catch {}
	}

	return null
}

/**
 * Returns the latest locally cached message timestamp for `channelId`, if available.
 * Used with `Math.max(Date.now(), latest)` so slight device/server clock skew
 * never leaves the newest pre-clear message visible.
 */
export function getLatestMessageTimestampMs(channelId: string): number | null {
	try {
		const MessageStore = Stores.MessageStore as MessageStoreType | undefined
		const collection = MessageStore?.getMessages?.(channelId)
		if (!collection) return null

		const lastMsg = collection.last?.()
		if (lastMsg) {
			const ts = getMessageTimestampMs(lastMsg)
			if (ts !== null) return ts
		}

		const list = collection.toArray?.() ?? collection._array
		if (!Array.isArray(list) || list.length === 0) return null

		let maxTs: number | null = null
		for (const msg of list) {
			const ts = getMessageTimestampMs(msg)
			if (ts !== null && (maxTs === null || ts > maxTs)) {
				maxTs = ts
			}
		}
		return maxTs
	} catch {
		return null
	}
}

function emitStoreChange(store: unknown) {
	if (!store || typeof store !== 'object') return
	const fluxStore = store as {
		emitChange?: () => void
		_version?: number
		_changeCallbacks?: { invokeAll?: () => void }
		_reactChangeCallbacks?: { invokeAll?: () => void }
	}

	try {
		if (typeof fluxStore.emitChange === 'function') {
			fluxStore.emitChange()
			return
		}
		if (typeof fluxStore._version === 'number') {
			fluxStore._version += 1
		}
		fluxStore._changeCallbacks?.invokeAll?.()
		fluxStore._reactChangeCallbacks?.invokeAll?.()
	} catch {}
}

/**
 * Triggers a strictly local refresh of the channel view without sending
 * any network requests or mutating Discord's MessageStore.
 */
export function refreshChannel(channelId?: string) {
	if (channelId) {
		const manager = activeManagers.get(channelId)
		if (manager) {
			try {
				if (
					typeof manager.reload === 'function' &&
					manager.reload.length === 0
				) {
					manager.reload()
				} else if (
					typeof manager.refresh === 'function' &&
					manager.refresh.length === 0
				) {
					manager.refresh()
				} else if (
					typeof manager.forceUpdate === 'function' &&
					manager.forceUpdate.length === 0
				) {
					manager.forceUpdate()
				}
			} catch {}
		}
	}

	emitStoreChange(Stores.MessageStore)
	emitStoreChange(Stores.RelationshipStore)
	emitStoreChange(Stores.ThemeStore)
}

export function resolveChannelLabel(channelId: string): string {
	try {
		const ChannelStore = Stores.ChannelStore as ChannelStoreType | undefined
		const UserStore = Stores.UserStore as UserStoreType | undefined
		const channel = ChannelStore?.getChannel?.(channelId)

		if (!channel) return `Channel ${channelId}`
		if (channel.name) {
			return channel.type === 3 ? channel.name : `#${channel.name}`
		}

		const recipientNames: string[] = []
		if (Array.isArray(channel.rawRecipients) && channel.rawRecipients.length) {
			for (const user of channel.rawRecipients) {
				const name = user.globalName ?? user.global_name ?? user.username
				if (name) recipientNames.push(name)
			}
		} else if (Array.isArray(channel.recipients) && channel.recipients.length) {
			for (const userId of channel.recipients) {
				const user = UserStore?.getUser?.(userId)
				const name = user?.globalName ?? user?.global_name ?? user?.username
				if (name) recipientNames.push(name)
			}
		}

		if (recipientNames.length === 1) return `@${recipientNames[0]}`
		if (recipientNames.length > 1) return recipientNames.join(', ')
	} catch {}

	return `Channel ${channelId}`
}

export function formatCutoffDate(cutoffMs: number): string {
	try {
		return new Date(cutoffMs).toLocaleString()
	} catch {
		return String(cutoffMs)
	}
}

export function showToast(
	key: string,
	text: string,
	variant: 'default' | 'success' | 'critical' = 'default',
	iconName?: string,
) {
	try {
		const icon = iconName ? lookupGeneratedIconComponent(iconName) : undefined
		ToastActionCreators.open(`${key}_${Date.now()}`, {
			text,
			variant,
			...(icon ? { icon } : {}),
		})
	} catch {}
}
