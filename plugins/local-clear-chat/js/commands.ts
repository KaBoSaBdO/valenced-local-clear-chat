import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { instead } from '@valenced/patcher'
import {
	getCurrentChannelId,
	getLatestMessageTimestampMs,
	refreshChannel,
	restoreChannelCutoff,
	setChannelCutoff,
	showToast,
} from './shared'
import type { PluginCleanupApi } from '@valenced/plugins/types'

const APPLICATION_COMMAND_TYPE_CHAT = 1
const APPLICATION_COMMAND_INPUT_TYPE_BUILT_IN = 0

interface CommandContext {
	channel?: { id?: string }
	guild?: { id?: string }
}

interface ApplicationCommand {
	id: string
	applicationId: string
	type: number
	inputType: number
	name: string
	displayName: string
	untranslatedName: string
	description: string
	displayDescription: string
	untranslatedDescription: string
	options?: unknown[]
	shouldHide?: () => boolean
	execute: (args: unknown[], ctx?: CommandContext) => void | Promise<void>
}

interface BuiltInCommandsModule {
	getBuiltInCommands(
		type: number | number[],
		includeBuiltIn?: boolean,
		includeDisabled?: boolean,
	): ApplicationCommand[]
}

function resolveCommandChannelId(ctx?: CommandContext): string | undefined {
	return ctx?.channel?.id ?? getCurrentChannelId()
}

function createCommands(): ApplicationCommand[] {
	const clearLocalCommand: ApplicationCommand = {
		id: '-9001',
		applicationId: '-1',
		type: APPLICATION_COMMAND_TYPE_CHAT,
		inputType: APPLICATION_COMMAND_INPUT_TYPE_BUILT_IN,
		name: 'clearlocal',
		displayName: 'clearlocal',
		untranslatedName: 'clearlocal',
		description:
			'Hide all messages in this chat locally on this device only (no delete requests sent).',
		displayDescription:
			'Hide all messages in this chat locally on this device only (no delete requests sent).',
		untranslatedDescription:
			'Hide all messages in this chat locally on this device only (no delete requests sent).',
		shouldHide: () => false,
		execute(_args, ctx) {
			try {
				const channelId = resolveCommandChannelId(ctx)
				if (!channelId) {
					showToast(
						'LOCAL_CLEAR_CHAT_NO_CHANNEL',
						'Could not determine current channel',
						'critical',
					)
					return
				}

				const now = Date.now()
				const latestTs = getLatestMessageTimestampMs(channelId)
				const cutoff = latestTs !== null ? Math.max(now, latestTs) : now

				void setChannelCutoff(channelId, cutoff).then(() => {
					refreshChannel(channelId)
				})
				refreshChannel(channelId)

				showToast(
					'LOCAL_CLEAR_CHAT_CLEARED',
					'Chat cleared locally',
					'success',
					'TrashIcon',
				)
			} catch {
				showToast(
					'LOCAL_CLEAR_CHAT_ERROR',
					'Failed to clear chat locally',
					'critical',
				)
			}
		},
	}

	const restoreLocalCommand: ApplicationCommand = {
		id: '-9002',
		applicationId: '-1',
		type: APPLICATION_COMMAND_TYPE_CHAT,
		inputType: APPLICATION_COMMAND_INPUT_TYPE_BUILT_IN,
		name: 'restorelocal',
		displayName: 'restorelocal',
		untranslatedName: 'restorelocal',
		description: 'Restore locally cleared messages in this chat.',
		displayDescription: 'Restore locally cleared messages in this chat.',
		untranslatedDescription: 'Restore locally cleared messages in this chat.',
		shouldHide: () => false,
		execute(_args, ctx) {
			try {
				const channelId = resolveCommandChannelId(ctx)
				if (!channelId) {
					showToast(
						'LOCAL_CLEAR_CHAT_NO_CHANNEL',
						'Could not determine current channel',
						'critical',
					)
					return
				}

				void restoreChannelCutoff(channelId).then(wasCleared => {
					if (!wasCleared) {
						showToast(
							'LOCAL_CLEAR_CHAT_NOT_CLEARED',
							'This chat is not locally cleared',
							'default',
						)
						return
					}

					refreshChannel(channelId)
					showToast(
						'LOCAL_CLEAR_CHAT_RESTORED',
						'Chat restored locally',
						'success',
						'RetryIcon',
					)
				})
			} catch {
				showToast(
					'LOCAL_CLEAR_CHAT_ERROR',
					'Failed to restore chat locally',
					'critical',
				)
			}
		},
	}

	return [clearLocalCommand, restoreLocalCommand]
}

function assignUniqueNegativeIds(
	existing: ApplicationCommand[],
	custom: ApplicationCommand[],
) {
	let minId = -9000
	const taken = new Set<string>()

	for (const cmd of existing) {
		if (!cmd?.id) continue
		taken.add(cmd.id)
		const parsed = Number.parseInt(cmd.id, 10)
		if (Number.isFinite(parsed) && parsed < minId) {
			minId = parsed
		}
	}

	for (const cmd of custom) {
		if (taken.has(cmd.id)) {
			minId -= 1
			while (taken.has(String(minId))) minId -= 1
			cmd.id = String(minId)
		}
		taken.add(cmd.id)
	}
}

export function registerSlashCommands(cleanup: PluginCleanupApi): () => void {
	const customCommands = createCommands()

	return getModules(
		withProps<BuiltInCommandsModule>('getBuiltInCommands'),
		commandsModule => {
			cleanup(
				instead(commandsModule, 'getBuiltInCommands', (args, orig) => {
					const res = Reflect.apply(orig, commandsModule, args)
					if (!Array.isArray(res)) return res

					const commandType = args[0]
					const matching = customCommands.filter(cmd => {
						if (cmd.shouldHide?.()) return false
						if (Array.isArray(commandType)) {
							return commandType.includes(cmd.type)
						}
						return cmd.type === commandType
					})

					if (matching.length === 0) return res

					assignUniqueNegativeIds(res, matching)
					return res.concat(matching)
				}),
			)
		},
	)
}
