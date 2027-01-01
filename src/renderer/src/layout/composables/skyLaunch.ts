import { onScopeDispose } from 'vue'
import { skyAPI } from '@renderer/api/desktopVoice'
import { generateChatSessionId } from '@renderer/common/chatRoute'
import { launchSky } from '@renderer/views/Assistant/composables/voiceAssistant'

/** 全局快捷键、托盘菜单打开 Sky。挂在常驻布局上：用户在哪个页面都要能打开 */
export function useSkyLaunch(): void {
  onScopeDispose(skyAPI.onLaunch(() => void launchSky(generateChatSessionId())))
}
