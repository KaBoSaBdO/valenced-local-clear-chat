import { registerSlashCommands } from './commands'
import { patchChatManager } from './filter'
import SettingsComponent from './settings'
import {
	bindStorage,
	DefaultStorage,
	syncCutoffsFromStorage,
	unbindStorage,
} from './shared'
import type { LocalClearChatStorage } from './shared'

export default plugin<{ jsonStorage: LocalClearChatStorage }>({
	jsonStorage: {
		load: true,
		default: DefaultStorage,
	},
	start({ cleanup, jsonStorage: storage }) {
		bindStorage(storage)

		cleanup(
			storage.subscribe(() => {
				syncCutoffsFromStorage()
			}),
			patchChatManager(cleanup),
			registerSlashCommands(cleanup),
			() => {
				unbindStorage()
			},
		)
	},
	SettingsComponent,
})
