import Page from '@valenced/components/Page'
import TableRowAssetIcon from '@valenced/components/TableRowAssetIcon'
import { Design } from '@valenced/discord/design'
import { ScrollView } from 'react-native'
import {
	DefaultStorage,
	formatCutoffDate,
	refreshChannel,
	resolveChannelLabel,
	restoreAllCutoffs,
	restoreChannelCutoff,
	showToast,
} from './shared'
import type { PluginSettingsComponent } from '@valenced/plugins/types'
import type { ComponentProps } from 'react'
import type { LocalClearChatStorage } from './shared'

const { Button, Card, Stack, TableRow, TableRowGroup, Text } = Design

type SettingsProps = ComponentProps<
	PluginSettingsComponent<{ jsonStorage: LocalClearChatStorage }>
>

export default function SettingsComponent({
	api: { jsonStorage: storage },
}: SettingsProps) {
	const data = storage.use() ?? DefaultStorage
	const cutoffs = data.cutoffs ?? {}

	const entries = Object.entries(cutoffs)
		.filter(([, ts]) => typeof ts === 'number' && Number.isFinite(ts))
		.sort(([, a], [, b]) => b - a)

	const handleRestoreOne = async (channelId: string) => {
		const restored = await restoreChannelCutoff(channelId, storage)
		if (restored) {
			refreshChannel(channelId)
			showToast(
				'LOCAL_CLEAR_CHAT_RESTORED',
				'Chat restored locally',
				'success',
				'RetryIcon',
			)
		}
	}

	const handleRestoreAll = async () => {
		const restoredIds = await restoreAllCutoffs(storage)
		if (restoredIds.length > 0) {
			for (const id of restoredIds) refreshChannel(id)
			showToast(
				'LOCAL_CLEAR_CHAT_RESTORED_ALL',
				`Restored ${restoredIds.length} cleared chat${restoredIds.length === 1 ? '' : 's'}`,
				'success',
				'RetryIcon',
			)
		}
	}

	return (
		<Page>
			<ScrollView>
				<Stack spacing={20}>
					<TableRowGroup
						title="Cleared Chats"
						description="Messages sent at or before each cutoff timestamp are hidden locally on this device only. Nothing is deleted from Discord."
					>
						{entries.length === 0 ? (
							<TableRow
								icon={<TableRowAssetIcon name="ChatIcon" />}
								label="No cleared chats"
								subLabel="Use /clearlocal inside any DM or channel to hide older messages on this device."
							/>
						) : (
							entries.map(([channelId, cutoffMs]) => (
								<TableRow
									key={channelId}
									icon={<TableRowAssetIcon name="TrashIcon" />}
									label={resolveChannelLabel(channelId)}
									subLabel={`Channel ID: ${channelId}\nCleared: ${formatCutoffDate(cutoffMs)}`}
									trailing={
										<Button
											size="sm"
											variant="secondary"
											text="Restore"
											onPress={() => {
												void handleRestoreOne(channelId)
											}}
										/>
									}
								/>
							))
						)}
					</TableRowGroup>

					{entries.length > 0 && (
						<Button
							variant="destructive"
							text={`Restore All (${entries.length})`}
							onPress={() => {
								void handleRestoreAll()
							}}
						/>
					)}

					<Card>
						<Stack spacing={8}>
							<Text variant="heading-md/semibold">Slash Commands</Text>
							<Text variant="body-sm/normal" color="text-muted">
								/clearlocal — Hide all current messages in this chat locally.
								New messages sent or received afterward will appear normally.
							</Text>
							<Text variant="body-sm/normal" color="text-muted">
								/restorelocal — Remove the local cutoff for this chat and show
								all hidden messages again.
							</Text>
						</Stack>
					</Card>
				</Stack>
			</ScrollView>
		</Page>
	)
}
