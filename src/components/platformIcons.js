import { Gamepad2, GamepadDirectional, Monitor } from 'lucide-react'

// One line icon per linked platform. Same glyphs as Settings > Connected
// accounts, so a platform looks the same on the profile, the Platforms list,
// the Achievements page and in Settings.
export const PLATFORM_ICONS = {
  steam: Monitor,
  psn: Gamepad2,
  xbox: Gamepad2,
  nintendo: GamepadDirectional,
}
